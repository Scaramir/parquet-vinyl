"""Exercise the split workflow with the native grid smoke-test fixtures."""


def check_split(evaluate, wait_for, step) -> None:
    """Drag the wide tab into a split and compare the id column from both panes."""
    preview = evaluate("""(() => {
        const tab = state.tabs.at(-1);
        const transfer = new DataTransfer();
        tab.el.dispatchEvent(new DragEvent("dragstart", {bubbles: true, cancelable: true, dataTransfer: transfer}));
        const overlay = document.querySelector("#split-drop");
        const rect = overlay.getBoundingClientRect();
        const event = {bubbles: true, cancelable: true, dataTransfer: transfer,
            clientX: rect.right - 4, clientY: rect.top + rect.height / 2};
        overlay.dispatchEvent(new DragEvent("dragover", event));
        const preview = !overlay.hidden && overlay.dataset.side === "right";
        overlay.dispatchEvent(new DragEvent("drop", event));
        return preview;
    })()""")
    step("tab drag previews the right split", preview)
    ready = wait_for("""state.split?.axis === "columns" &&
        document.querySelectorAll(".split-tab .tab").length === 2 &&
        visibleTabs().every(tab => tab.grid?.rowCount > 0)""")
    step("side-by-side panes and merged tab", ready)
    if not ready:
        return

    evaluate("""(() => {
        for (const tab of visibleTabs()) tab.grid.plot.columns = ["id"];
        openSchema(activeTab().grid);
        return true;
    })()""")
    plotted = wait_for("""(() => {
        const button = Array.from(document.querySelectorAll(".selection button"))
          .find(item => item.textContent === "Compare (2)");
        if (!button || button.disabled) return false;
        button.click();
        return true;
    })()""")
    labels = plotted and wait_for("""(() => {
        const labels = Array.from(document.querySelectorAll(".series-label strong"));
        return labels.length === 2 && labels[0].textContent.includes("Left · ") &&
            labels[1].textContent.includes("Right · ") &&
            labels.every(label => label.textContent.endsWith(" / id"));
    })()""")
    step("density comparison includes the id column from each dataset", labels)
    evaluate("document.querySelector('.schema-dialog')?.close()")

    evaluate("""(() => {
        document.querySelector("#btn-split").click();
        document.querySelector('.split-menu select[aria-label="Place second table"]').value = "top";
        Array.from(document.querySelectorAll(".split-menu button"))
            .find(button => button.textContent === "Split").click();
        return true;
    })()""")
    step("stacked panes", wait_for("""state.split?.axis === "rows" &&
        document.querySelectorAll(".pane.active").length === 2"""))
    evaluate("activateTab(state.tabs.at(-1).id)")
