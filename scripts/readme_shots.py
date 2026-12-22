"""Generate README screenshots with Windows WebView2 and temporary synthetic data.

Run python scripts/readme_shots.py from the project root.
"""
import logging
import os
import tempfile
import threading
import time
from pathlib import Path

from pv.cpu import limit_process

ROOT = Path(__file__).resolve().parents[1]
FIELDS = ["edge_ms", "origin_ms", "archive_ms"]


def generate(path):
    """Stream two million synthetic requests with three latency profiles."""
    import polars as pl

    i = pl.col("request_id")

    def uniform(seed):
        return ((i.hash(seed) % 1000000) + 1) / 1000001

    def normal(seed):
        return (-2 * uniform(seed).log()).sqrt() * (6.283185 * uniform(seed + 1)).cos()

    frame = pl.LazyFrame().select(pl.int_range(0, 2000000).alias("request_id"))
    frame.select(
        i,
        (pl.datetime(2026, 12, 1, 8) + pl.duration(seconds=i)).dt.strftime("%H:%M:%S").alias("utc_time"),
        pl.when(uniform(12) > 0.035).then((uniform(13) * 512).round(1)).alias("payload_kb"),
        (24 + normal(4) * 4).round(2).alias(FIELDS[0]),
        (35 + (normal(6) * 0.38 + 2.65).exp()).round(2).alias(FIELDS[1]),
        (pl.when(uniform(8) < 0.6).then(71).otherwise(91) + normal(9) * 6).round(2).alias(FIELDS[2]),
        (uniform(11) < 0.73).alias("cache_hit"),
        (i.hash(2) % 4).replace_strict(dict(enumerate(["Berlin", "Tokyo", "London", "Toronto"]))).alias("region"),
    ).sink_parquet(path, engine="streaming")


def capture(window, name):
    """Ask the WebView2 UI thread for a PNG of the app content."""
    from Microsoft.Web.WebView2.Core import CoreWebView2CapturePreviewImageFormat
    from System import Action
    from System.IO import MemoryStream

    stream = MemoryStream()
    tasks = []

    def start():
        core = window.native.webview.CoreWebView2
        tasks.append(core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream))

    window.native.Invoke(Action(start))
    if not tasks[0].Wait(10000):
        raise TimeoutError(name)
    (ROOT / "docs" / name).write_bytes(bytes(stream.ToArray()))
    stream.Dispose()


def show_theme_split(window):
    """Hold a WebView transition between two live themes for the grid shot."""
    window.run_js("""
        const splitStyle = document.createElement('style');
        splitStyle.textContent = `
          ::view-transition-old(root), ::view-transition-new(root) {
            animation: none;
            mix-blend-mode: normal;
          }
          ::view-transition-new(root) {
            clip-path: polygon(70% 0, 100% 0, 100% 100%, 63.33% 100%);
          }
          ::view-transition-group(root) { animation-duration: 60s; }
        `;
        document.head.append(splitStyle);
        appearance.restore('dark', 'teal');
        window.themeSplit = document.startViewTransition(() => {
            appearance.restore('light', 'teal');
        });
        window.themeSplit.ready.then(() => window.splitReady = true);
    """)


def shoot(window):
    def wait_for(expression):
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if window.evaluate_js(expression):
                time.sleep(0.5)
                return
            time.sleep(0.15)
        raise TimeoutError(expression)

    wait_for("document.querySelectorAll('.mini-hist').length >= 4")
    wait_for("window.pv.activeTab().grid.stats[0]?.rows === 2000000")
    # Fit five complete rows while preserving the toolbar and column summaries.
    width, height = window.width, window.height
    viewport = "document.querySelector('.grid-viewport').clientHeight"
    target = window.evaluate_js("5 * document.querySelector('.grid-sizer .row').offsetHeight")
    original = window.evaluate_js(viewport)
    window.resize(width, height + target - original)
    wait_for(f"{viewport} === {target}")
    show_theme_split(window)
    wait_for("window.splitReady")
    capture(window, "requests.png")
    window.run_js("window.themeSplit.skipTransition(); appearance.restore('dark', 'rose')")
    window.resize(width, height)
    wait_for(f"{viewport} === {original}")
    window.run_js(f"""
        const gridForShots = window.pv.activeTab().grid;
        gridForShots.plot.field = "edge_ms";
        gridForShots.plot.columns = {FIELDS!r};
        openSchema(gridForShots);
    """)
    wait_for("document.querySelector('.schema-dialog')?.innerText.includes('Compare (3)')")
    window.run_js("Array.from(document.querySelectorAll('.schema-dialog button')).find(b => b.textContent === 'Compare (3)').click()")
    wait_for("document.querySelectorAll('.comparison .series-label').length === 3")
    capture(window, "density.png")


def main():
    limit_process()
    os.environ.setdefault("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--single-process --disable-gpu")
    import webview
    from pv.app import APP_NAME, STATIC_DIR, Backend

    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
        path = Path(folder) / "requests.parquet"
        generate(path)
        backend = Backend([str(path)], restore=False)
        window = webview.create_window(APP_NAME, str(STATIC_DIR / "index.html"), js_api=backend,
                                       width=1396, height=825, min_size=(880, 280), easy_drag=False)
        backend.attach_window(window)
        complete = threading.Event()

        def run():
            try:
                window.run_js("appearance.restore('dark', 'teal')")
                shoot(window)
                complete.set()
            except Exception:
                logging.exception("Could not capture README screenshots")
            finally:
                window.destroy()

        window.events.loaded += run
        webview.start()
        if not complete.is_set():
            raise SystemExit(1)


if __name__ == "__main__":
    def timeout():
        logging.error("WebView2 capture timed out")
        os._exit(1)

    guard = threading.Timer(65, timeout)
    guard.daemon = True
    guard.start()
    main()

