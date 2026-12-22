"""Measure filtering and scrolling on demo_data/big.parquet.

Run python scripts/bench_response.py for the desktop or add --headless for Node.
"""

import argparse
import json
import logging
import os
import statistics
import subprocess
import threading
from pathlib import Path

from pv.cpu import limit_process

HERE = Path(__file__).resolve().parent
DATA = HERE.parent / "demo_data" / "big.parquet"
METHODS = {
    "app_info",
    "get_initial_paths",
    "get_session_state",
    "register_file",
    "count_rows",
    "fetch_window",
    "set_filters",
    "column_stats",
}


def headless(backend, repeat):
    """Use a simulated DOM and a serial JSON pipe for the Python bridge."""
    with subprocess.Popen(
        ["node", str(HERE / "responses_node.cjs"), str(repeat)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    ) as node:
        try:
            for line in node.stdout:
                request = json.loads(line)
                if "samples" in request:
                    return request["samples"]
                if request["name"] not in METHODS:
                    raise ValueError(f"Unknown benchmark method {request['name']}")
                result = getattr(backend, request["name"])(*request["args"])
                print(
                    json.dumps({"id": request["id"], "result": result}),
                    file=node.stdin,
                    flush=True,
                )
            raise RuntimeError("Node grid benchmark exited without samples")
        finally:
            if node.poll() is None:
                node.terminate()


def desktop(backend, repeat):
    """Run inside the native webview so Python polling is outside the timings."""
    import webview
    from pv.app import STATIC_DIR

    samples = {}
    window = webview.create_window(
        "pv response benchmark",
        str(STATIC_DIR / "index.html"),
        js_api=backend,
        width=1280,
        height=800,
        easy_drag=False,
    )
    backend.attach_window(window)

    def run():
        try:
            code = (HERE / "responses.js").read_text(encoding="utf-8")
            window.run_js(
                code + f"\nmeasureResponses({repeat})"
                ".then(samples => window.benchResult = {samples})"
                ".catch(e => window.benchResult = {error:String(e)});"
            )
            while not window.events.closed.wait(0.5):
                result = window.evaluate_js("window.benchResult || null")
                if result:
                    if "error" in result:
                        raise RuntimeError(result["error"])
                    samples.update(result["samples"])
                    break
        except Exception:
            logging.exception("Desktop response measurement failed")
        finally:
            window.destroy()

    window.events.loaded += run
    webview.start()
    if not samples:
        raise RuntimeError("Desktop benchmark closed without samples")
    return samples


def timeout():
    logging.error(
        "Response benchmark timed out. Check the desktop renderer and demo file."
    )
    os._exit(1)


def main():
    from pv.app import Backend

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repeat", type=int, default=10)
    parser.add_argument("--headless", action="store_true")
    parser.add_argument(
        "--timeout", type=int, default=90, help="Overall timeout in seconds"
    )
    args = parser.parse_args()
    if min(args.repeat, args.timeout) < 1:
        parser.error("Repeat and timeout must be positive")
    if not DATA.is_file():
        parser.error("Run python scripts/make_sample_data.py first")
    limit_process()

    backend = Backend([str(DATA)], restore=False)
    mode = headless if args.headless else desktop
    print(f"{mode.__name__} | 1 warm-up + {args.repeat} runs | {DATA.name}", flush=True)
    guard = threading.Timer(args.timeout, timeout)
    guard.daemon = True
    guard.start()
    try:
        samples = mode(backend, args.repeat)
    finally:
        guard.cancel()
    print(f"{'Interaction':32} {'Median':>10} {'Min':>10} {'Max':>10}  (ms)")
    for name, values in samples.items():
        print(
            f"{name:32} {statistics.median(values):10.2f} {min(values):10.2f} {max(values):10.2f}"
        )


if __name__ == "__main__":
    main()
