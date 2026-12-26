function bindLookupSelection({node,base,selectionPanel,embedded,open,load}) {
    let selectionDialog;
    function selectionQuery(word) {
        if (typeof word !== "string" || !word.trim() || word.length > 180) return;
        if (load && typeof dailyWords==="undefined") {
            load().then(ready=>{ if (ready) selectionQuery(word); });
            return;
        }
        if (selectionPanel) {
            open(word, null, {global:true});
            return;
        }
        if (embedded) {
            parent.postMessage({type:"daily-selection-query", word}, "*");
            return;
        }
        if (selectionDialog?.open) {
            selectionDialog.querySelector("iframe").contentWindow.postMessage({type:"daily-selection-query", word}, "*");
            return;
        }
        const dialog = node("dialog");
        dialog.className = "daily-selection-dialog";
        dialog.setAttribute("aria-label","选区查词");
        const panel = node("iframe");
        panel.title = "选区查词";
        const url = new URL("shared/selection-lookup.html", base);
        url.hash = encodeURIComponent(word);
        panel.src = url.href;
        dialog.append(panel);
        document.body.append(dialog);
        selectionDialog = dialog;
        dialog.addEventListener("cancel", event => {
            event.preventDefault();
            dismissLookupSurface(dialog,() => dialog.close());
        });
        dialog.addEventListener("close", () => {
            dialog.remove();
            if (selectionDialog === dialog) selectionDialog = null;
        }, {once:true});
        dailyWords.showModal(dialog);
    }
    window.addEventListener("message", event => {
        if (selectionPanel && event.source === parent && event.data?.type === "daily-selection-query")
            selectionQuery(event.data.word);
        if (selectionDialog?.open && event.source === selectionDialog.querySelector("iframe").contentWindow &&
            event.data?.type === "daily-selection-close") {
            const dialog = selectionDialog;
            dismissLookupSurface(dialog,() => dialog.close());
        }
    });
    if (selectionPanel) selectionQuery(decodeURIComponent(location.hash.slice(1)));
    const editable = "input,textarea,[contenteditable]:not([contenteditable=false])";
    function selectedWord() {
        const selection = getSelection();
        if (!selection?.rangeCount || selection.isCollapsed || document.activeElement?.closest(editable)) return "";
        const range = selection.getRangeAt(0);
        if ([range.startContainer, range.endContainer].some(n =>
            (n.nodeType === Node.ELEMENT_NODE ? n : n.parentElement)?.closest(editable))) return "";
        const word = selection.toString().trim();
        return word.length <= 180 ? word : "";
    }
    function wordAtPointer({clientX, clientY, target}) {
        const position = document.caretPositionFromPoint?.(clientX, clientY);
        const caret = position ? null : document.caretRangeFromPoint?.(clientX, clientY);
        const text = position?.offsetNode ?? caret?.startContainer;
        if (text?.nodeType !== Node.TEXT_NODE || !target.contains(text)) return null;

        const offset = position?.offset ?? caret.startOffset;
        const range = document.createRange();
        for (const {0:word, index} of text.data.matchAll(/@?[\p{Script=Latin}\p{M}\d]+(?:['’_-][\p{Script=Latin}\p{M}\d]+)*/gu)) {
            if (index > offset) break;
            const end = index + word.length;
            if (end < offset || word.length > 180 || !/\p{Script=Latin}/u.test(word)) continue;
            range.setStart(text, index);
            range.setEnd(text, end);
            // A caret can snap to neighboring text even when the pointer is in whitespace.
            if (Array.from(range.getClientRects()).some(rect =>
                clientX >= rect.left && clientX < rect.right && clientY >= rect.top && clientY < rect.bottom)) {
                return {word, text, index};
            }
        }
        return null;
    }
    const selectionButton = node("button", "🔍");
    selectionButton.type = "button";
    selectionButton.className = "daily-selection-search";
    selectionButton.setAttribute("aria-label", "查询选中文字");
    selectionButton.title = "查询选中文字";
    let buttonWord = "", dragging = false, placement = 0;
    function hideSelectionButton() {
        cancelAnimationFrame(placement);
        placement = 0;
        buttonWord = "";
        selectionButton.remove();
    }
    function queryPageText(word) {
        hideSelectionButton();
        selectionQuery(word);
    }
    function placeSelectionButton() {
        placement = 0;
        const word = selectedWord();
        if (!word || dragging || selectionDialog?.open) return hideSelectionButton();
        const range = getSelection().getRangeAt(0);
        const point = range.commonAncestorContainer;
        const owner = (point.nodeType === Node.ELEMENT_NODE ? point : point.parentElement)?.closest("dialog[open]") || document.body;
        if (document.querySelector("dialog:modal") && !owner.matches("dialog:modal")) return hideSelectionButton();
        const viewport = window.visualViewport;
        const left = viewport?.offsetLeft || 0, top = viewport?.offsetTop || 0;
        const right = left + (viewport?.width || innerWidth), bottom = top + (viewport?.height || innerHeight);
        const lines = Array.from(range.getClientRects()).filter(r => r.width && r.height &&
            r.bottom > top && r.top < bottom && r.right > left && r.left < right);
        if (!lines.length) return hideSelectionButton();
        if (selectionButton.parentElement !== owner) owner.append(selectionButton);
        buttonWord = word;
        const gap = 6;
        const {width, height} = selectionButton.getBoundingClientRect();
        const selectionTop = Math.max(top, Math.min(...lines.map(line => line.top)));
        const selectionBottom = Math.min(bottom, Math.max(...lines.map(line => line.bottom)));
        const beside = Math.max(...lines.map(line => line.right)) + gap;
        const middle = (selectionTop + selectionBottom - height) / 2;
        const maxX = right - width - gap, maxY = bottom - height - gap;
        let x = lines.at(-1).right - width, y;
        if (beside <= maxX) {
            x = beside;
            y = middle;
        } else if (selectionBottom + gap <= maxY) {
            y = selectionBottom + gap;
        } else if (selectionTop - height - gap >= top + gap) {
            x = lines[0].right - width;
            y = selectionTop - height - gap;
        } else {
            x = Math.min(...lines.map(line => line.left)) - width - gap;
            y = middle;
        }
        selectionButton.style.left = Math.max(left + gap, Math.min(maxX, x)) + "px";
        selectionButton.style.top = Math.max(top + gap, Math.min(maxY, y)) + "px";
    }
    function queuePlacement() {
        if (!placement && !dragging) placement = requestAnimationFrame(placeSelectionButton);
    }
    selectionButton.addEventListener("pointerdown", event => event.preventDefault());
    selectionButton.addEventListener("click", () => queryPageText(buttonWord));
    document.addEventListener("selectionchange", queuePlacement);
    document.addEventListener("pointerdown", event => {
        if (event.button === 0 && event.target !== selectionButton) {
            dragging = true;
            hideSelectionButton();
        }
    }, true);
    function finishSelection() {
        dragging = false;
        queuePlacement();
    }
    window.addEventListener("pointerup", finishSelection);
    window.addEventListener("pointercancel", finishSelection);
    function reposition() { if (buttonWord) queuePlacement(); }
    document.addEventListener("scroll", reposition, {capture:true, passive:true});
    window.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("scroll", reposition);
    window.addEventListener("blur", () => { dragging = false; hideSelectionButton(); });
    document.addEventListener("contextmenu", event => {
        // A touch long-press starts selection; the reader can adjust its handles before searching.
        if (event.defaultPrevented || event.pointerType === "touch" || event.target.closest(editable)) return;
        const canReadPointer = event.button === 2 && !event.target.closest("select");
        const word = selectedWord() || (canReadPointer && wordAtPointer(event)?.word);
        if (!word) return;
        event.preventDefault();
        queryPageText(word);
    });
    const tapControls = editable + ",a,button,select,label,summary,[role=button],[role=link]";
    let touchStart, lastTap;
    function clearTaps() { touchStart = lastTap = null; }
    function tapDistance(a, b) { return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); }
    document.addEventListener("touchstart", event => {
        if (event.defaultPrevented || event.touches.length !== 1 || event.target.closest(tapControls)) {
            clearTaps();
            return;
        }
        touchStart = {point:event.touches[0], time:event.timeStamp};
    }, {passive:true});
    document.addEventListener("touchmove", event => {
        if (touchStart && tapDistance(touchStart.point, event.touches[0]) > 12) clearTaps();
    }, {passive:true});
    document.addEventListener("touchcancel", clearTaps, {passive:true});
    document.addEventListener("touchend", event => {
        if (!touchStart) return;
        const start = touchStart;
        touchStart = null;
        const point = event.changedTouches[0], time = event.timeStamp;
        if (event.defaultPrevented || time - start.time > 300 || tapDistance(start.point, point) > 12) {
            lastTap = null;
            return;
        }
        const hit = wordAtPointer({clientX:point.clientX, clientY:point.clientY, target:event.target});
        const previous = lastTap;
        lastTap = hit && {hit, point, time};
        if (!hit || !previous || time - previous.time > 350 || tapDistance(previous.point, point) > 24 ||
            previous.hit.text !== hit.text || previous.hit.index !== hit.index) return;
        lastTap = null;
        // Suppress the browser's double-tap action only after the lookup gesture matches.
        event.preventDefault();
        queryPageText(hit.word);
    }, {passive:false});
    return selectionQuery;
}
