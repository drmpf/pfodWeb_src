/*   
   pfodWebMouse.js
 * (c)2025 Forward Computing and Control Pty. Ltd.
 * NSW Australia, www.forward.com.au
 * This code is not warranted to be fit for any purpose. You may only use it at your own risk.
 * This generated code may be freely used for both private and commercial use
 * provided this copyright is maintained.
 */

// Touch and mouse event handling for the drawing canvas.
// Interprets pointer events as pfod touchZone interactions and feeds commands
// to the request queue. Also manages touchAction overlay rendering.
//
// Exports:    window.pfodWebMouse singleton object, window.TouchZoneSpecialValues constants
// Depends on: DrawingViewer instance (drawingViewer global from connectionSetup.js),
//             TouchZoneFilters from drawingDataProcessor.js,
//             redraw.js (pfodWebMouse.redraw set by setupEventListeners)
// Called by:  connectionSetup.js setupEventListeners (wires canvas pointer events),
//             drawingProcessing.js processPendingResponses (calls processPendingResponses
//             indirectly via mouse-up → pfodWebMouse.handleMouseUp),
//             navigationAndQueue.js scheduleNextUpdate (reads touchActionInputOpen),
//             keepAliveAndHttp.js fetchRefresh (reads touchActionInputOpen)

// Sentinel values used when a touch zone's coordinate field refers to the
// pixel row or column of the touch point rather than a fixed offset.
const TouchZoneSpecialValues = {
  TOUCHED_COL: 65534, // Only used in touchZone actions to specify touched col value
  TOUCHED_ROW: 65532, // Only used in touchZone actions to specify touched row value
};

// pfodDevice/pfodParser TouchActionInput dialogs auto-escape/un-escape the 5
// restricted characters { } | ` ~ round-trip (see escapeDocs.txt) — unlike
// plain String Input screens, where the user must escape manually. These two
// helpers implement that round-trip for showTextInputDialog().

// Decode the 5 restricted-char escapes back to their literal characters when
// loading an existing value into the dialog for editing, so the user sees
// (and can freely retype) the true current text rather than escape codes.
// Any literal `\uXXXX` (backslash + 'u' + exactly 4 hex digits) surviving in
// the result is then re-escaped to `&#92;uXXXX` — otherwise it would be
// silently swallowed by the live \uXXXX->Unicode-char conversion on the next
// keystroke, or misread as a real Unicode escape. This mirrors pfodApp's own
// "converts \u.... to &#92;u.... to maintain the text" load-time behaviour.
function _pfodDwgUnescapeRestrictedChars(str) {
  if (!str) return str;
  return str
    .replace(/&#96;/g,  '`')
    .replace(/&#123;/g, '{')
    .replace(/&#124;/g, '|')
    .replace(/&#125;/g, '}')
    .replace(/&#126;/g, '~')
    .replace(/\\u([0-9a-fA-F]{4})/g, '&#92;u$1');
}

// Escape the 5 restricted characters in the user's typed text before sending
// it to the pfodDevice, matching the automatic escaping TouchActionInput
// performs (unlike plain String Input screens, which send raw text and rely
// on the user to escape manually). Order is irrelevant — none of the 5
// replacement sequences contains any of the other 4 source characters.
function _pfodDwgEscapeRestrictedChars(str) {
  if (!str) return str;
  return str
    .replace(/`/g,  '&#96;')
    .replace(/\{/g, '&#123;')
    .replace(/\|/g, '&#124;')
    .replace(/\}/g, '&#125;')
    .replace(/~/g,  '&#126;');
}

// Make pfodWebMouse available globally for browser use
window.pfodWebMouse = {
  // Flag to track if touchActionInput dialog is currently open
  touchActionInputOpen: false,

  // Helper method to calculate scale factors based on actual rendered canvas size
  // This handles layout changes (like raw message view) that affect canvas display
  getCanvasScale: function() {
    const rect = this.canvas.getBoundingClientRect();
    if (!this.redraw) throw new Error('[pfodWebMouse] getCanvasScale: redraw not set');
    // _menuDrawingName is set on the proxy context used for per-item menu canvases
    const currentDrawingName = this._menuDrawingName;
    const drawingData = this.redraw.redrawDrawingManager.drawingsData[currentDrawingName];
    if (!drawingData) throw new Error(`[pfodWebMouse] getCanvasScale: no drawing data for "${currentDrawingName}"`);
    const logicalWidth = drawingData.data.x;
    const logicalHeight = drawingData.data.y;
    return {
      scaleX: rect.width / logicalWidth,
      scaleY: rect.height / logicalHeight,
      rect: rect
    };
  },

  // Wire mouse/touch event listeners on a per-item menu canvas.
  // Creates a proxy context that redirects this.canvas to the per-item canvas and
  // scopes makeBackup() to return only that drawing's touch zones / actions so that
  // findTouchZoneAt and handleTouchZoneActivation operate on the correct drawing.
  // menuItemCmd is the menu item's cmd character (e.g. 'D' for |+D~z) used as the
  // identifier in touch zone commands so each drawing sends its own cmd, not the
  // last one set on the shared drawingViewer.currentIdentifier.
  setupMenuCanvasListeners: function(canvas, drawingName, menuItemCmd, drawingViewer) {
    const self = this;

    // Proxy extends drawingViewer but overrides canvas and drawing name
    const proxy = Object.create(drawingViewer);
    proxy.canvas = canvas;
    proxy._menuDrawingName = drawingName;
    proxy.currentIdentifier = menuItemCmd;

    // Proxy redraw overrides makeBackup to scope to the per-drawing collections
    const origRedraw = drawingViewer.redraw;
    const proxyRedraw = Object.create(origRedraw);
    proxyRedraw.makeBackup = function() {
      const backup = origRedraw.makeBackup.call(origRedraw);
      if (!backup) return null;
      const dm = origRedraw.redrawDrawingManager;
      // No backup.drawingName field — the menuDwg loadCmd is recovered from
      // the request cmd in the response handler via _resolveLoadCmdFromRequest,
      // and from this.<menuDrawingName> in pfodWebMouse handlers.  Snapshot
      // ONLY the touched menuDwg's merged collections (the data that touchAction
      // processing mutates), keyed under [drawingName] so the structure mirrors
      // DrawingManager.allXXX.
      backup.allTouchZonesByCmd[drawingName]        = JSON.parse(JSON.stringify(dm.allTouchZonesByCmd[drawingName]        || {}));
      backup.allTouchActionsByCmd[drawingName]      = JSON.parse(JSON.stringify(dm.allTouchActionsByCmd[drawingName]      || {}));
      backup.allTouchActionInputsByCmd[drawingName] = JSON.parse(JSON.stringify(dm.allTouchActionInputsByCmd[drawingName] || {}));
      backup.allUnindexedItems[drawingName]         = JSON.parse(JSON.stringify(dm.allUnindexedItems[drawingName]         || []));
      backup.allIndexedItemsByNumber[drawingName]   = JSON.parse(JSON.stringify(dm.allIndexedItemsByNumber[drawingName]   || {}));
      return backup;
    };
    proxy.redraw = proxyRedraw;

    // A press means the PRIMARY button.  Without this a right-click ran the
    // whole press path — on a drawing with no touchZones it sent the menu
    // item's cmd and held the display, while the browser opened a context
    // menu over the top.  handleMouseUp already ignores an up it saw no
    // down for, so guarding the down alone is enough.
    const primaryOnly = (fn) => (e) => { if (e.button === 0) fn(e); };
    canvas.addEventListener('mousedown',  primaryOnly((e) => self.handleMouseDown.call(proxy, e)));
    canvas.addEventListener('mouseup',    (e) => self.handleMouseUp.call(proxy, e));
    canvas.addEventListener('mousemove',  (e) => self.handleMouseMove.call(proxy, e));
    canvas.addEventListener('mouseleave', (e) => self.handleMouseLeave.call(proxy, e));
    canvas.addEventListener('click',      (e) => self.handleClick.call(proxy, e));
    // The drawing is not a document: there is nothing on it to copy, save or
    // inspect, and a menu popping up over it is the browser acting on a
    // press the canvas is supposed to own.  Covers the right-click above and
    // the touch long-press that raises the same menu on Android.
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    // Gestures are withheld from the browser declaratively — `touch-action:
    // none` on the canvas (pfodCommon.css) — rather than by cancelling
    // touchstart here.  Same effect, said once in one place, and it does not
    // depend on every listener remembering to do it.
    const multiTouch = (e) => e.touches && e.touches.length > 1;
    canvas.addEventListener('touchstart', (e) => {
      // A second finger is never ours: every touchZone is single-finger and
      // these handlers only read touches[0].  Ignoring it stops a zoom
      // being recorded as a press.
      if (multiTouch(e)) return;
      self.handleMouseDown.call(proxy, e.touches[0]);
    }, { passive: false });
    canvas.addEventListener('touchmove', (e) => {
      if (multiTouch(e)) return;
      // Every one-finger drag on a drawing belongs to the drawing.  A drag
      // that starts on empty canvas is NOT diverted into scrolling the menu
      // — that was tried and is not wanted; the menu is scrolled from the
      // strip beside the drawing (pfodMenuDisplay's scroll gutter).
      //
      // Belt and braces to `touch-action: pinch-zoom` (pfodCommon.css),
      // which is what withholds panning from the browser: harmless where
      // the browser was not going to pan anyway, and it costs nothing to be
      // explicit once the gesture is known to be a one-finger drag.
      e.preventDefault();
      self.handleMouseMove.call(proxy, e.touches[0]);
    }, { passive: false });
    canvas.addEventListener('touchend', (e) => {
      self.handleMouseUp.call(proxy, e.changedTouches[0]);
      if (multiTouch(e)) return;   // the tail of a zoom is the browser's
      // handleClick is what carries the CLICK touchZone filter, and it was
      // only ever reached through the mouse `click` event — which a touch
      // device does not deliver here, since the browser's synthesised mouse
      // events are suppressed below.  So a CLICK-filter zone did nothing at
      // all on Android while the same zone worked on Windows.  Run it
      // directly.  Safe to call unconditionally: it checks hasDragged and
      // the long-press timeout itself, exactly as it does for a mouse, and
      // handleMouseUp above handles different filters (UP / DOWN_DRAG_UP),
      // so nothing fires twice.
      self.handleClick.call(proxy, e.changedTouches[0]);
      // THIS is where the cancel belongs.  A browser follows a touch with
      // synthesised mouse events — mousedown, mouseup, click — and this
      // canvas listens for all three, so without it every tap on a drawing
      // would run the handlers a second time.  Cancelling touchend
      // suppresses them, and by then the gesture is over, so no zoom or
      // scroll can be affected by it.
      e.preventDefault();
    }, { passive: false });
  },

  /// End the display hold a press-on-a-touchZone started, and let the
  /// screen catch up: drain anything the hold queued, and re-arm the refresh
  /// timer (processPendingResponses does that itself, on both the empty and
  /// non-empty paths).  Safe to call when no hold is active — it returns
  /// immediately, so every gesture-ending path can call it unconditionally.
  ///
  /// This is the ONLY thing that clears holdingUpdates.  Leaving the canvas
  /// or dragging out of the zone deliberately does not: the button is still
  /// down and the user may drag back in, so the display stays held until the
  /// pointer is genuinely released.
  /// @param {object} viewer — the DrawingViewer (or per-canvas proxy)
  /// @param {string} why — for the log line
  _endTouchHold: function(viewer, why) {
    if (!viewer || !viewer.touchState || !viewer.touchState.holdingUpdates) return;
    console.log(`[TOUCH_HOLD] Released by ${why} — resuming redraws and refresh`);
    viewer.touchState.holdingUpdates = false;
    window.pfodWebMouse._holdViewer = null;
    viewer.processPendingResponses();
  },

  setupEventListeners: function(drawingViewer) {
    // Initialize touchActionBackups on global object only if it doesn't exist to preserve existing backups
    if (window.pfodWebMouse.touchActionBackups === undefined) {
      window.pfodWebMouse.touchActionBackups = null;
    }

    // Canvas-level listeners are wired per-item by setupMenuCanvasListeners().
    // These document-level ones are the safety net for a gesture that ENDS
    // somewhere the canvas never hears about: press on a touchZone, drag off
    // the canvas, release.  Without them the hold started by that press would
    // never be cleared, and the refresh timer — cancelled at mousedown — would
    // stay cancelled, since every path that re-arms it runs off the timer
    // firing, a response arriving, or processPendingResponses.  Registered
    // once for the app, not once per drawing.
    if (!window.pfodWebMouse._documentUpWired) {
      window.pfodWebMouse._documentUpWired = true;
      const release = (why) => () => {
        const held = window.pfodWebMouse._holdViewer || drawingViewer;
        held.touchState.isDown = false;
        // End pfodApp's fingerDown, and run any refresh cycle it skipped
        // (pfodApp reschedules a refresh it skipped for fingerDown).
        held.touchState.fingerDownOnDwg = false;
        if (held.touchState.refreshSkippedForTouch) {
          held.touchState.refreshSkippedForTouch = false;
          drawingViewer.scheduleNextUpdate();
        }
        window.pfodWebMouse._endTouchHold(held, why);
      };
      document.addEventListener('mouseup', release('document mouseup'));
      document.addEventListener('touchend', release('document touchend'));
      document.addEventListener('touchcancel', release('touchcancel'));
    }
  },

  // Mouse and touch event handlers
  handleMouseDown: function(e) {
    console.info(`[MOUSE_DOWN] called handleMouseDown`);

    // Get canvas-relative coordinates and scale factors
    const scale = window.pfodWebMouse.getCanvasScale.call(this);
    const x = (e.clientX - scale.rect.left) / scale.scaleX;
    const y = (e.clientY - scale.rect.top) / scale.scaleY;

    let minTouch_mm = 9;
    let minPercent = 2 / 100;
    let colPixelsHalf9mm = (96 * minTouch_mm) / (2 * 25.4); // half 9mm to add to both sides
    let rowPixelsHalf9mm = (96 * minTouch_mm) / (2 * 25.4);
    if ((scale.rect.width * minPercent) > colPixelsHalf9mm) {
      colPixelsHalf9mm = scale.rect.width * minPercent;
    }
    if ((scale.rect.height * minPercent) > rowPixelsHalf9mm) {
      rowPixelsHalf9mm = scale.rect.height * minPercent;
    }
    console.log(`DOWN in touchZone: enlarge by ${colPixelsHalf9mm} x ${rowPixelsHalf9mm}`);
    colPixelsHalf9mm = colPixelsHalf9mm / scale.scaleX;
    rowPixelsHalf9mm = rowPixelsHalf9mm / scale.scaleY;
    console.log(`DOWN in touchZone: canvas ${scale.rect.width} x ${scale.rect.height}`);
    console.log(`DOWN in touchZone: enlarge by dwg coords ${colPixelsHalf9mm} x ${rowPixelsHalf9mm}`);

    // Update touch state.  isDown means only "the pointer is down" — it
    // drives drag tracking (handleMouseMove/Up both early-return without it),
    // so it is set for every press, including one that lands on nothing.
    // Whether the press HOLDS the display is decided below, once we know if
    // it hit a touchZone.
    console.info(`[MOUSE_DOWN] Setting touchState.isDown = true`);
    this.touchState.wasDown = this.touchState.isDown;
    this.touchState.isDown = true;

    this.touchState.startX = x;
    this.touchState.startY = y;
    this.touchState.lastX = x;
    this.touchState.lastY = y;
    this.touchState.startTime = Date.now();
    this.touchState.hasDragged = false;
    this.touchState.hasEnteredZones.clear();


    // Find the touchZone at this position
    const foundTouchZone = window.pfodWebMouse.findTouchZoneAt.call(this, x, y, colPixelsHalf9mm, rowPixelsHalf9mm);
    this.touchState.targetTouchZone = foundTouchZone;

    // A drawing with NO touchZones at all is just a picture on a menu item,
    // so pressing it is pressing that item: send the MENU ITEM's cmd, here
    // on the way DOWN.
    //
    // On the way down, not on a click, because "was that a click or a drag"
    // is a question with no good answer on a touchscreen — a finger always
    // moves a little — and there is nothing to decide anyway: a drawing
    // with no active areas has only one thing a press can mean.
    //
    // this.currentIdentifier is that cmd: setupMenuCanvasListeners puts the
    // menu item's own cmd on each per-canvas proxy, so a press reports the
    // item it belongs to rather than whatever was last set on the shared
    // viewer.  pfodMenuDisplay._handleClick is the path every other menu
    // item's press takes, so the menu-version cache applies to this one too.
    const dmDown = this.redraw.redrawDrawingManager;
    const dwgDown = this._menuDrawingName;
    const hasAnyTouchZones =
      Object.keys(dmDown.allTouchZonesByCmd[dwgDown] || {}).length > 0;
    // pfodApp sets fingerDown on ACTION_DOWN anywhere on a drawing that has
    // touchZones (V2_ImageRowHolder: haveActiveRegions), and not at all on
    // one without.  Cleared by the document-level release listener.
    this.touchState.fingerDownOnDwg = hasAnyTouchZones;
    if (!foundTouchZone && !hasAnyTouchZones) {
      const itemCmd = this.currentIdentifier;
      if (itemCmd && window.pfodMenuDisplay) {
        console.info(`[MOUSE_DOWN] No touchZones in "${dwgDown}" — sending menu item cmd "${itemCmd}"`);
        window.pfodMenuDisplay._handleClick(itemCmd);
      } else {
        console.warn(`[MOUSE_DOWN] No touchZones and no menu item cmd for "${dwgDown}"`);
      }
    }

    // What HOLDS the display until the press is released: a press on a live
    // touchZone, and a press on a drawing that has none (which has just sent
    // its menu item's cmd above — the reply to that must not be painted
    // under the finger that asked for it).
    //
    // findTouchZoneAt excludes TOUCH_DISABLED zones, so pressing one of
    // those — or pressing empty canvas on a drawing that HAS zones — holds
    // nothing and auto-refresh carries on: a disabled zone is meant to
    // swallow the touch, not freeze the drawing.  The hold stays set through
    // a drag out of the zone or off the canvas and is cleared only when the
    // gesture ends (_endTouchHold).
    if (foundTouchZone || !hasAnyTouchZones) {
      this.touchState.holdingUpdates = true;
      // Remember WHICH viewer is holding.  Canvas events run against a
      // per-canvas proxy (setupMenuCanvasListeners) carrying that drawing's
      // own canvas/_menuDrawingName/redraw, so the document-level release
      // has to drain through the same one rather than the base viewer.
      window.pfodWebMouse._holdViewer = this;
      if (this.updateTimer) {
        clearTimeout(this.updateTimer);
        this.updateTimer = null;
        console.info(`[MOUSE_DOWN] Cancelled refresh timer`);
      }
    } else {
      console.info(`[MOUSE_DOWN] Outside every touchZone — refresh left running`);
    }

    // Only back up state when this touchZone actually has a touchAction/
    // touchActionInput that will fire and need reverting later — a click
    // outside every touchZone, or on one with neither, never applies any
    // optimistic edit, so there's nothing to back up or later restore.
    // Checked against the LIVE DrawingManager (keyed by cmd, same shape
    // makeBackup's own snapshot uses) rather than any existing backup,
    // since none may exist yet.
    if (foundTouchZone) {
      const dm = this.redraw.redrawDrawingManager;
      const dwg = this._menuDrawingName;
      const hasActions = (dm.allTouchActionsByCmd[dwg]?.[foundTouchZone.cmd]?.length > 0);
      const hasInput = !!dm.allTouchActionInputsByCmd[dwg]?.[foundTouchZone.cmd];
      if (hasActions || hasInput) {
        console.info(`[TOUCH_ACTION] Creating backup using redraw.makeBackup()`);
        window.pfodWebMouse.touchActionBackups = this.redraw.makeBackup();
        if (!window.pfodWebMouse.touchActionBackups) {
          console.info(`[TOUCH_ACTION] Failed to create backup - makeBackup() returned null`);
        }
      }
    }

    // Handle basic TOUCH filter (default if no filter specified)
    if (foundTouchZone && (foundTouchZone.filter === TouchZoneFilters.TOUCH || foundTouchZone.filter === 0)) {
      console.log(`TOUCH in touchZone: cmd=${foundTouchZone.cmd}`);
      window.pfodWebMouse.handleTouchZoneActivation.call(this, foundTouchZone, TouchZoneFilters.TOUCH, x, y);
    } 

    // If we found a touchZone with a DOWN filter, handle it
    if (foundTouchZone && (foundTouchZone.filter & TouchZoneFilters.DOWN)) {
      console.log(`Mouse DOWN in touchZone: cmd=${foundTouchZone.cmd}, filter=${foundTouchZone.filter}`);
      window.pfodWebMouse.handleTouchZoneActivation.call(this, foundTouchZone, TouchZoneFilters.DOWN, x, y);
    }
    // If we found a touchZone with a DOWN_UP / DOWN_DRAG_UP filter, handle it show touchActions but no msg yet
    if (foundTouchZone && (foundTouchZone.filter & TouchZoneFilters.DOWN_DRAG_UP)) {
      console.log(`Mouse DOWN in touchZone: cmd=${foundTouchZone.cmd}, filter=${foundTouchZone.filter}`);
      window.pfodWebMouse.handleTouchZoneActivation.call(this, foundTouchZone, TouchZoneFilters.DOWN, x, y, false);
    }

    // If we found a touchZone with a CLICK filter, handle it
//    if (foundTouchZone && (foundTouchZone.filter & TouchZoneFilters.CLICK)) {
//      console.log(`Mouse DOWN in touchZone: cmd=${foundTouchZone.cmd}, filter=${foundTouchZone.filter}`);
//      window.pfodWebMouse.handleTouchZoneActivation.call(this, foundTouchZone, TouchZoneFilters.DOWN, x, y, false); // show touchActions but no msg
//    }
    
    // If the touchZone supports PRESS (long press), set up a timer
    if (foundTouchZone && (foundTouchZone.filter & TouchZoneFilters.PRESS)) {
      if (this.touchState.longPressTimer) {
        clearTimeout(this.touchState.longPressTimer);
      }

      // Set a timer for long press (700ms is standard)
      this.touchState.longPressTimer = setTimeout(() => {
        if (this.touchState.isDown && this.touchState.targetTouchZone === foundTouchZone) {
          console.log(`Long PRESS in touchZone: cmd=${foundTouchZone.cmd}`);
          window.pfodWebMouse.handleTouchZoneActivation.call(this, foundTouchZone, TouchZoneFilters.PRESS, this.touchState.lastX, this.touchState.lastY);
        }
      }, 700);
    }
  },

  handleMouseMove: function(e) {
    if (!this.touchState.isDown) {
      // console.log(`[MOUSE_MOVE] Ignoring - mouse not down`);
      return;
    }
    // console.log(`[MOUSE_MOVE] Processing mouse move event`);

    // Get canvas-relative coordinates and scale factors
    const scale = window.pfodWebMouse.getCanvasScale.call(this);
    const x = (e.clientX - scale.rect.left) / scale.scaleX;
    const y = (e.clientY - scale.rect.top) / scale.scaleY;

    let minTouch_mm = 9;
    let minPercent = 2 / 100;
    let colPixelsHalf9mm = (96 * minTouch_mm) / (2 * 25.4); // half 9mm to add to both sides
    let rowPixelsHalf9mm = (96 * minTouch_mm) / (2 * 25.4);
    if ((scale.rect.width * minPercent) > colPixelsHalf9mm) {
      colPixelsHalf9mm = scale.rect.width * minPercent;
    }
    if ((scale.rect.height * minPercent) > rowPixelsHalf9mm) {
      rowPixelsHalf9mm = scale.rect.height * minPercent;
    }
    console.log(`DRAG in touchZone enlarge by ${colPixelsHalf9mm} x ${rowPixelsHalf9mm}`);
    colPixelsHalf9mm = colPixelsHalf9mm / scale.scaleX;
    rowPixelsHalf9mm = rowPixelsHalf9mm / scale.scaleY;
    console.log(`DRAG in touchZone canvas ${scale.rect.width} x ${scale.rect.height}`);
    console.log(`DRAG in touchZone enlarge by dwg coords ${colPixelsHalf9mm} x ${rowPixelsHalf9mm}`);

    // Update current position
    this.touchState.lastX = x;
    this.touchState.lastY = y;

    // Calculate distance moved from start point
    const dx = x - this.touchState.startX;
    const dy = y - this.touchState.startY;
    const distance = Math.sqrt(dx * dx + dy * dy);

    // Only consider as drag if moved more than a small threshold
    //
    // No dead zone, deliberately.  A finger wobble on a touchZone whose
    // filter does not include DRAG sends nothing anyway — the filter, not a
    // distance threshold, is what decides whether movement means anything.
    // On one that DOES include DRAG, a wobble is a drag and sending it is
    // correct.  Repeats cannot pile up either: a queued drag cmd for this
    // zone replaces the one already waiting, so there is only ever the
    // latest one outstanding (see addToRequestQueue's type replacement).
    if (distance > 0) {
      console.log(`[MOUSE_DRAG] Distance moved: ${distance.toFixed(2)}, setting hasDragged = true`);
      this.touchState.hasDragged = true;

      // Find touchZone at current position
      const currentTouchZone = window.pfodWebMouse.findTouchZoneAt.call(this, x, y, colPixelsHalf9mm, rowPixelsHalf9mm);
      console.log(`[MOUSE_DRAG] CurrentTouchZone:`, currentTouchZone ? `cmd=${currentTouchZone.cmd}, filter=${currentTouchZone.filter}` : 'null');

      // Handle ENTRY/EXIT events
      if (currentTouchZone !== this.touchState.targetTouchZone) {
        // Handle EXIT from previous touchZone
        if (this.touchState.targetTouchZone && (this.touchState.targetTouchZone.filter & TouchZoneFilters.EXIT)) {
          console.log(`EXIT from touchZone: cmd=${this.touchState.targetTouchZone.cmd}`);
          window.pfodWebMouse.handleTouchZoneActivation.call(this, this.touchState.targetTouchZone, TouchZoneFilters.EXIT, x, y, false);
        }

        // Handle ENTRY to new touchZone
        if (currentTouchZone && (currentTouchZone.filter & TouchZoneFilters.ENTRY)) {
          // Only trigger ENTRY once per touch sequence for this zone
          if (!this.touchState.hasEnteredZones.has(currentTouchZone)) {
            console.log(`ENTRY to touchZone: cmd=${currentTouchZone.cmd}`);
            window.pfodWebMouse.handleTouchZoneActivation.call(this, currentTouchZone, TouchZoneFilters.ENTRY, x, y, false);
            this.touchState.hasEnteredZones.add(currentTouchZone);
          }
        }

        this.touchState.targetTouchZone = currentTouchZone;
      }

      // Handle DRAG events for current touchZone
      if (currentTouchZone && (currentTouchZone.filter & TouchZoneFilters.DRAG)) {
        console.warn(`[MOUSE_DRAG] DRAG filter detected - calling handleTouchZoneActivation for cmd=${currentTouchZone.cmd}`);
        window.pfodWebMouse.handleTouchZoneActivation.call(this, currentTouchZone, TouchZoneFilters.DRAG, x, y);
      } else if (currentTouchZone) {
        console.log(`[MOUSE_DRAG] TouchZone found but no DRAG filter - filter=${currentTouchZone.filter}, DRAG=${TouchZoneFilters.DRAG}`);
        console.log(`[MOUSE_DRAG] Binary check: (${currentTouchZone.filter} & ${TouchZoneFilters.DRAG}) = ${currentTouchZone.filter & TouchZoneFilters.DRAG}`);
      }
      // Handle DRAG events for current touchZone
      if (currentTouchZone && (currentTouchZone.filter & TouchZoneFilters.DOWN_DRAG_UP)) {
        console.log(`[MOUSE_DRAG] DOWN_DRAG_UP filter detected - calling handleTouchZoneActivation for cmd=${currentTouchZone.cmd}`);
        window.pfodWebMouse.handleTouchZoneActivation.call(this, currentTouchZone, TouchZoneFilters.DRAG, x, y,false); // show but not send
      } else if (currentTouchZone) {
        console.log(`[MOUSE_DRAG] TouchZone found but no DOWN_DRAG_UP filter - filter=${currentTouchZone.filter}, DOWN_DRAG_UP=${TouchZoneFilters.DOWN_DRAG_UP}`);
        console.log(`[MOUSE_DRAG] Binary check: (${currentTouchZone.filter} & ${TouchZoneFilters.DOWN_DRAG_UP}) = ${currentTouchZone.filter & TouchZoneFilters.DOWN_DRAG_UP}`);
      }

      // Check if we've left the original touchzone that started the drag
      if (this.touchState.targetTouchZone && !currentTouchZone) {
        console.warn('[MOUSE_DRAG] Left original touchzone area - dropping the drag target');

        // The display stays HELD.  The button is still down and the user may
        // drag back in, so pending responses are deliberately not drained
        // here — draining re-arms the refresh timer, and the screen would
        // start updating under a finger that has not been lifted.  The hold
        // is released when the gesture really ends, by mouse up or by the
        // document-level listener if the release lands off the canvas.
        //
        // Reset mouse state since we've left the drag area
        this.touchState.wasDown = this.touchState.isDown;
        this.touchState.isDown = false;
        this.touchState.targetTouchZone = null;
        this.touchState.hasEnteredZones.clear();
      }
    }
  },

  handleMouseUp: function(e) {
    if (!this.touchState.isDown) return;

    // Get canvas-relative coordinates and scale factors
    const scale = window.pfodWebMouse.getCanvasScale.call(this);
    const x = (e.clientX - scale.rect.left) / scale.scaleX;
    const y = (e.clientY - scale.rect.top) / scale.scaleY;

    // Cancel long press timer if active
    if (this.touchState.longPressTimer) {
      clearTimeout(this.touchState.longPressTimer);
      this.touchState.longPressTimer = null;
    }

    // Handle UP and DOWN_DRAG_UP events for current touchZone
    if (this.touchState.targetTouchZone) {
      // Handle UP filter - Works
      if (this.touchState.targetTouchZone.filter & TouchZoneFilters.UP) {
        console.log(`Mouse UP in touchZone: cmd=${this.touchState.targetTouchZone.cmd}`);
        window.pfodWebMouse.handleTouchZoneActivation.call(this, this.touchState.targetTouchZone, TouchZoneFilters.UP, x, y);
      }
      // Handle DOWN_DRAG_UP filter - only sends on finger up - Works
      // Sent as an UP touch (`4), as pfodApp does: V2_ImageRowHolder sends
      // the release of a DOWN_UP zone with DWG_UP_FLAG, not DWG_DOWN_UP_FLAG.
      // else-if: a zone with both UP and DOWN_UP sends the release once, as
      // pfodApp's sendDwgMsgPrivate does.
      else if (this.touchState.targetTouchZone.filter & TouchZoneFilters.DOWN_DRAG_UP) {
        console.log(`DOWN_UP in touchZone: cmd=${this.touchState.targetTouchZone.cmd}`);
        window.pfodWebMouse.handleTouchZoneActivation.call(this, this.touchState.targetTouchZone, TouchZoneFilters.UP, x, y);
      }
    }

    // Reset touch state FIRST to allow final redraw
    console.log(`[MOUSE_UP] Setting touchState.isDown = false`);
    this.touchState.wasDown = this.touchState.isDown;
    this.touchState.isDown = false;

    // Note: touchAction backup is restored on RESPONSE RECEIPT (see
    // requestQueue.js [TOUCH_RESTORE]).  Touch-up itself does not restore.
    if (window.pfodWebMouse.touchActionBackups) {
      const backup = window.pfodWebMouse.touchActionBackups;
      const dwg = this._menuDrawingName;
      console.log(`[MOUSE_UP] TouchAction backup exists for "${dwg}" — restore deferred until response receipt`);
      console.log(`[MOUSE_UP] Backup contains: unindexed=${backup.allUnindexedItems?.[dwg]?.length || 0}, indexed=${Object.keys(backup.allIndexedItemsByNumber?.[dwg] || {}).length}`);
    } else {
      console.log(`[MOUSE_UP] No touchAction backup exists`);
    }

    // THEN release the hold and process any pending responses queued while
    // it was active (_endTouchHold drains them and re-arms the refresh timer).
    // Still call processPendingResponses directly when no hold was active —
    // a press that hit nothing never held anything, but the queue is drained
    // the same way either way.
    if (this.touchState.holdingUpdates) {
      window.pfodWebMouse._endTouchHold(this, 'mouse up');
    } else {
      this.processPendingResponses();
    }
    this.touchState.targetTouchZone = null;
    this.touchState.hasEnteredZones.clear();
  },

  handleMouseLeave: function(e) {
    console.log('[MOUSE_LEAVE] Mouse left canvas area');
    if (this.touchState.isDown) {
      console.log('[MOUSE_LEAVE] Mouse was down - dropping the drag target, display stays held');

      // Same as the drag-out path above: the button is still down, so the
      // display stays held and nothing is drained here.  Release happens on
      // mouse up, or on the document-level mouseup/touchend if the pointer is
      // let go outside the canvas — which is exactly the case this branch is
      // about, and the reason that safety net exists (see setupEventListeners).

      // Reset touch state
      this.touchState.wasDown = this.touchState.isDown;
      this.touchState.isDown = false;
      this.touchState.targetTouchZone = null;
      this.touchState.hasEnteredZones.clear();
    }
  },

  handleClick: function(e) {
    // Check if mouse was held down for longer than PRESS timeout (700ms)
    // If so, ignore this click as it was a long press
    const currentTime = Date.now();
    const pressDuration = currentTime - this.touchState.startTime;
    if (pressDuration >= 700) {
      console.log(`Ignoring click - mouse was held down for ${pressDuration}ms (long press)`);
      this.touchState.hasDragged = false;
      return;
    }

    // Get canvas-relative coordinates and scale factors
    const scale = window.pfodWebMouse.getCanvasScale.call(this);
    const x = (e.clientX - scale.rect.left) / scale.scaleX;
    const y = (e.clientY - scale.rect.top) / scale.scaleY;

    let minTouch_mm = 9;
    let minPercent = 2 / 100;
    let colPixelsHalf9mm = (96 * minTouch_mm) / (2 * 25.4); // half 9mm to add to both sides
    let rowPixelsHalf9mm = (96 * minTouch_mm) / (2 * 25.4);
    if ((scale.rect.width * minPercent) > colPixelsHalf9mm) {
      colPixelsHalf9mm = scale.rect.width * minPercent;
    }
    if ((scale.rect.height * minPercent) > rowPixelsHalf9mm) {
      rowPixelsHalf9mm = scale.rect.height * minPercent;
    }
    console.log(`CLICK in touchZone: enlarge by ${colPixelsHalf9mm} x ${rowPixelsHalf9mm}`);
    colPixelsHalf9mm = colPixelsHalf9mm / scale.scaleX;
    rowPixelsHalf9mm = rowPixelsHalf9mm / scale.scaleY;
    console.log(`CLICK in touchZone: canvas ${scale.rect.width} x ${scale.rect.height}`);
    console.log(`CLICK in touchZone: enlarge by dwg coords ${colPixelsHalf9mm} x ${rowPixelsHalf9mm}`);

    // Find touchZone at click position
    const touchZone = window.pfodWebMouse.findTouchZoneAt.call(this, x, y, colPixelsHalf9mm, rowPixelsHalf9mm);

    // Handle basic CLICK event without drag
    if (!this.touchState.hasDragged) {
      if (touchZone) {
        // Handle CLICK filter
        if (touchZone && (touchZone.filter & TouchZoneFilters.CLICK)) {
          console.log(`CLICK in touchZone: cmd=${touchZone.cmd}`);
          window.pfodWebMouse.handleTouchZoneActivation.call(this, touchZone, TouchZoneFilters.CLICK, x, y, false);
          if (this.touchState.clickTimer) {
           clearTimeout(this.touchState.clickTimer);
          }

          // Set a timer for display of click touchActions (100ms is standard)
          this.touchState.clickTimer = setTimeout(() => {
            window.pfodWebMouse.handleTouchZoneActivation.call(this, touchZone, TouchZoneFilters.CLICK, this.touchState.lastX, this.touchState.lastY);
          }, 100);
          return;
        } 
      } else {
        // Outside every touchZone of a drawing that HAS touchZones: nothing
        // to do.  A drawing with NO touchZones is not handled here at all —
        // its press sends the menu item's cmd on the way DOWN
        // (handleMouseDown), so that a press means the same thing on a
        // touchscreen as under a mouse without having to guess whether the
        // finger that moved two pixels meant a click or a drag.
        console.log("Touch outside defined touchZones - ignoring");
      }
    }

    // Safety net: Restore touchActions and process any pending responses if mouse state got out of sync

    if (this.pendingResponseQueue.length > 0) {
      console.info(`[QUEUE] Safety net: Processing ${this.pendingResponseQueue.length} pending responses in handleClick`);
      this.processPendingResponses();
    }

    // Reset drag state
    this.touchState.hasDragged = false;
  },

  // Find touchZone containing specified coordinates (instance method)
  // touchZone object
  //    touchZoneObject = {
  //        type: "touchZone",
  //        xSize: xSize,
  //        ySize: ySize,
  //        cmd: cmd,
  //        idx: idx
  //        xOffset: xOffset,
  //        yOffset: yOffset,
  //        filter: filter,
  //        centered: "true"
  //    }
  
  // row col extra in dwg coords
  findTouchZoneAt: function(x, y, colExtra, rowExtra) { 
    console.info(`[FIND_TOUCH_ZONE] findTouchZoneAt called with x:${x} y:${y} colExtra:${colExtra} rowExtra:${rowExtra}`);

    // Collect all visible touchZones
    let visibleTouchZones = [];

    // Hit-testing is a query, not a revert operation, so it reads the
    // LIVE DrawingManager rather than touchActionBackups — a backup may
    // legitimately not exist yet (handleMouseDown calls this BEFORE
    // deciding whether one is even needed) or not exist at all (a click
    // whose zone has no touchAction/touchActionInput never gets one — see
    // handleMouseDown). touchZone geometry itself isn't something a
    // touchAction mutates, so the live collections are exactly as stable
    // as a mousedown-time snapshot would be for this purpose.
    const dwg = this._menuDrawingName;
    const allTouchZones = (this.redraw && dwg) ? this.redraw.redrawDrawingManager.allTouchZonesByCmd[dwg] : undefined;
    console.info(`[FIND_TOUCH_ZONE] DEBUG allTouchZonesByCmd["${dwg}"] returned ${Object.keys(allTouchZones || {}).length} touchZones:`, Object.keys(allTouchZones || {}));
    if (allTouchZones === undefined) {
        console.info(`[FIND_TOUCH_ZONE] allTouchZonesByCmd["${dwg}"] returned undefined during ${this.touchState?.isDown ? 'DRAG' : 'NORMAL'} operation`);
        return null;
    }
    for (const cmd in allTouchZones) {
      const zone = allTouchZones[cmd];

      // Only include visible and non-disabled zones
      if (zone.visible !== false && zone.filter !== TouchZoneFilters.TOUCH_DISABLED) {
        visibleTouchZones.push(zone);
      }
    }
    console.info(`[FIND_TOUCH_ZONE] number of visible touchZones ${visibleTouchZones.length}`);

    // Sort by idx (high idx first) last one wins if it over lays earlier one
    //visibleTouchZones.sort((a, b) => (b.idx || 0) - (a.idx || 0));

    // returns -ve if outside rect else min (x-x_middle,y-y_middle)
    // Check if point is inside any touchZone
    let currentZone = null;
    let currentBounds = null;
    let current_colMin = 0;
    let current_rowMin = 0;
    for (const zone of visibleTouchZones) {
      // Calculate touchZone bounds in dwg coords
      let bounds = window.pfodWebMouse.calculateTouchZoneBounds.call(this, zone);
      // apply min extra
      bounds.left -= colExtra;
      bounds.right += colExtra;
      bounds.top -= rowExtra;
      bounds.bottom += rowExtra;
      bounds.width = bounds.right - bounds.left;
      bounds.height = bounds.bottom - bounds.top;
      console.info(`[FIND_TOUCH_ZONE] TouchZone: cmd=${zone.cmd}, left:${bounds.left} right:${bounds.right} top:${bounds.top} bottom:${bounds.bottom}`);
      // Check if point is inside bounds
      let insideZone = (x >= bounds.left && x <= bounds.left + bounds.width &&
        y >= bounds.top && y <= bounds.top + bounds.height);
      if (!insideZone) {
        continue;
      }
      colMin = Math.min(x - bounds.left, bounds.right - x); // closest col to edge
      rowMin = Math.min(y - bounds.top, bounds.bottom - y); // closest row to edge
      if (currentZone == null) {
        // make sure these are set for rect compare on next call
        currentZone = zone;
        current_colMin = colMin;
        current_rowMin = rowMin;
        currentBounds = bounds;
         console.info(`[FIND_TOUCH_ZONE] TouchZone: cmd=${currentZone.cmd}, colMin:${colMin} rowMin:${rowMin})`);
        continue;
      } else { // have current
        let currentIdx = currentZone.idx;
        let thisIdx = zone.idx;
        if (currentIdx != thisIdx) {
          if (currentIdx > thisIdx) {
            // currentZone; // wins
            continue;
          } else if (thisIdx > currentIdx) {
            currentZone = zone;
            current_colMin = colMin;
            current_rowMin = rowMin;
            currentBounds = bounds;
            continue;
          }
        } else { // same idx so compare overlaps  
           console.info(`[FIND_TOUCH_ZONE] TouchZone: cmd=${zone.cmd}, colMin:${colMin} rowMin:${rowMin})`);

          // else // continue to check overlaps
          // Returns true if `a` contains `b`
          // if current contains this return current
          // i.e. larger rect sits over smaller one but only if it completely covers it.
          // used for dragging
          // normally touchZones do not have/need indices
          // this approach allows you to put a whole dwg touchZone over other dwgs and
          // then click and drag them (identified by their position on the dwg)
          // without triggering the underlying dwgs own touchZones.
          //
          // touchZones ordered in the order they (first) arrived
          // if a late touchZone exactly overlays an earlier on the later (higher) touchZone is the active one!!
          // NOTE: rectf can have -ve values It is not limited to screen
          const contains = (a, b) => a.left <= b.left && a.top <= b.top && a.right >= b.right && a.bottom >= b.bottom;
          if (contains(zone, currentZone)) { // later zone contains earlier
            currentZone = zone;
            current_colMin = colMin;
            current_rowMin = rowMin;
            currentBounds = bounds;
            continue;
          } else if (contains(currentZone, zone)) {
            // no change
            continue;
          } else {
            // check overlap for best fit
            // else compare based on min overlap dimension
            // x_overlap = Math.max(0, Math.min(x12,x22) - Math.max(x11,x21));
            // y_overlap = Math.max(0, Math.min(y12,y22) - Math.max(y11,y21));
            // x11 = left y11 = top x12 = right, y12 = bottom
            // MUST overlap since point in both so can skip Math.max(0...
            let colOverlap = Math.min(bounds.right, currentBounds.right) - Math.max(bounds.left, currentBounds.left);
            let rowOverlap = Math.min(bounds.bottom, currentBounds.bottom) - Math.max(bounds.top, currentBounds.top);
            // console.info(`[FIND_TOUCH_ZONE] colOverlap:${colOverlap} rowOverlap:${rowOverlap})`);

            let compareCol = true;
            // need this for long rectangles
            if (colOverlap == rowOverlap) {
              // check both dimensions point in col dimension
              let col_min = Math.min(current_colMin, colMin);
              let row_min = Math.min(current_rowMin, rowMin);
              // console.info(`[FIND_TOUCH_ZONE] col_min:${col_min} row_min:${row_min})`);
              if (col_min < row_min) {
                // since overlap equal then this also implies col_max > row_max
                // closest to col boundry
                // compareCol == true;
              } else {
                compareCol = false;
              }
            } else if (colOverlap < rowOverlap) {
              // compareCol == true;
            } else {
              compareCol = false;
            }
            if (compareCol) {
              // check point in col dimension
              if (current_colMin <= colMin) {
                // nearer edge of current so choose this
                // if equal later ones take precedence
                currentZone = zone;
                current_colMin = colMin;
                current_rowMin = rowMin;
                currentBounds = bounds;
              } else {
                // return current;
              }
            } else {
              // check point in row dimension
              if (current_rowMin <= rowMin) {
                // nearer edge of current so choose this
                currentZone = zone;
                current_colMin = colMin;
                current_rowMin = rowMin;
                currentBounds = bounds;
              } else {
                // return current;
              }
            }
          }
        }
      }
    }
    if (currentZone) {
      console.info(`[FIND_TOUCH_ZONE] returning TouchZone: cmd=${currentZone.cmd}`);
    } else {
      console.info(`[FIND_TOUCH_ZONE] returning TouchZone: null`);
    }
    return currentZone; // the one found
  },

  // Calculate the bounds of a touchZone in canvas coordinates (instance method)
  // left, right, top, bottom
  calculateTouchZoneBounds: function(zone) {
    // Get the transform
    if (!zone.transform) throw new Error(`[pfodWebMouse] calculateTouchZoneBounds: transform missing on zone cmd="${zone.cmd}"`);
    const transform = zone.transform;

    // Get properties with defaults
    const xOffset = parseFloat(zone.xOffset);
    const yOffset = parseFloat(zone.yOffset || 0);
    const xSize = parseFloat(zone.xSize || 1); // min size is 1
    const ySize = parseFloat(zone.ySize || 1);
    const centered = zone.centered === 'true' || zone.centered === true;

    // Apply transform scale
    const scaledXOffset = xOffset * transform.scale;
    const scaledYOffset = yOffset * transform.scale;
    const scaledXSize = xSize * transform.scale;
    const scaledYSize = ySize * transform.scale;

    // Calculate bounds based on centered property
    let x, y, width, height;

    if (centered) {
      // As pfodApp (V2_ImageActiveAreaUpdate sortRect then setRect): a
      // negative size first reflects the zone about its offset, then it is
      // centred on that.  Matches redraw.js's centred rectangles/touchZones.
      width = Math.abs(scaledXSize);
      height = Math.abs(scaledYSize);
      x = transform.x + scaledXOffset + Math.min(scaledXSize, 0) - width / 2;
      y = transform.y + scaledYOffset + Math.min(scaledYSize, 0) - height / 2;
    } else {
      // For non-centered zones, handle negative sizes
      if (scaledXSize >= 0) {
        x = transform.x + scaledXOffset;
        width = scaledXSize;
      } else {
        x = transform.x + scaledXOffset + scaledXSize; // Move start point left
        width = Math.abs(scaledXSize);
      }

      if (scaledYSize >= 0) {
        y = transform.y + scaledYOffset;
        height = scaledYSize;
      } else {
        y = transform.y + scaledYOffset + scaledYSize; // Move start point up
        height = Math.abs(scaledYSize);
      }
    }

    //        return { x, y, width, height };
    let left = x;
    let right = x + width;
    let top = y;
    let bottom = y + height;
    return {
      left,
      right,
      top,
      bottom,
      width,
      height
    };
  },

  /**
   * Prefix a drawing touch cmd with the version of the drawing that owns the
   * touched zone, e.g. {HFP~AS3`37`3`0} -> {X01:HFP~AS3`37`3`0}.  For a zone
   * in an inserted drawing that is the inserted drawing's version, not the
   * menu drawing's.  pfodApp does the same: the touch is queued with
   * touched.getLoadCmd() (V2_ImageRowHolder.sendMsgAfterDialog), the drawing
   * the zone was loaded from, and pfodAppState.sendMessageAndWait adds
   * getCurrentImageVersion(imageLoadCmd).
   * The version comes from the drawing's in-memory data or its per-connection
   * cache (DrawingManager.getStoredVersion), the same lookup drawing loads use.
   * Called with `this` = the DrawingViewer.
   * @param {string} drawingName - load cmd of the drawing owning the touchZone
   *        (touchZone.parentDrawingName), e.g. "p" or an inserted drawing's
   * @param {string} cmd - the touch cmd, starting with '{'
   * @returns {string} cmd with "<version>:" after the '{', or cmd unchanged
   *          when the drawing has no version
   */
  addDwgVersion: function(drawingName, cmd) {
    const connectionId = getConnectionIdentifier(this.connectionManager);
    const version = this.redraw.redrawDrawingManager.getStoredVersion(drawingName, connectionId);
    console.log(`[TOUCH_VERSION] drawingName: ${drawingName}, version: "${version}"`);
    return version ? '{' + version + ':' + cmd.substring(1) : cmd;
  },

  /**
   * Work out one coordinate (col or row) of a touch on a touchZone, exactly as
   * pfodApp does (V2_ImageRowHolder.processImageEvent and
   * V2_ImageActiveAreaUpdate.sortRect / setLimitedRect):
   *   1. the pointer, less the zone's push-zero base, divided by its scale, in
   *      the drawing's own (unscaled) units; Java's (int) truncates towards 0.
   *      The zone's own offset is NOT subtracted.
   *   2. limited to the zone: a negative size is first sorted (offset += size,
   *      size = -size); a centred zone is then offset by half its size; a
   *      fractional start is rounded, the end truncated.
   *      So a centred zone with a negative size is the positive one
   *      reflected about its left/top edge: offset 50 size -20 spans 20..40
   *      (size 20: 40..60), the same as redraw.js draws centred rectangles and
   *      touchZones and calculateTouchZoneBounds hit-tests them.
   *      See touchZoneColRow.md.
   * e.g. x~AS3~12~8~31~-4 under z~0~8 touched 6 units in from its left gives
   * col 37 (zone spans 31..43), and VSlider's offset(-1,0).size(2,-255) gives
   * col -1..1, row -255..0.
   *
   * @param {number} pointer - pointer x (or y) in the root drawing's units
   * @param {number} base - zone.transform.x (or .y), its push-zero base
   * @param {number} scale - zone.transform.scale, its push-zero scale
   * @param {number} offset - the zone's xOffset (or yOffset) as sent
   * @param {number} size - the zone's xSize (or ySize) as sent, may be negative
   * @param {boolean|string} centred - true for a centred zone (xc)
   * @returns {number} the touched col (or row), an integer
   */
  touchedColOrRow: function(pointer, base, scale, offset, size, centred) {
    let value = Math.trunc((pointer - base) / scale);
    if (size < 0) {
      offset += size;
      size = -size;
    }
    if (centred === true || centred === 'true') {
      offset -= size / 2;
    }
    let start = Math.trunc(offset);
    if (offset !== start) {
      start = Math.trunc(offset + 0.5);
    }
    const end = Math.trunc(offset + size);
    if (value < start) value = start;
    if (value > end) value = end;
    return value;
  },

  // Handle touchZone activation by queueing a request (instance method)
  handleTouchZoneActivation: function(touchZone, touchType, x, y, sendMsg = true) {
    if (!touchZone.cmd) throw new Error('[pfodWebMouse] handleTouchZoneActivation: touchZone.cmd is missing or empty');

    // Skip disabled touchZones
    if (touchZone.filter & TouchZoneFilters.TOUCH_DISABLED) return;

    // The touched col/row, as pfodApp works them out (see touchZoneColRow.md):
    // the touch point in the drawing's own coordinates under the zone's push
    // zero, NOT measured from the zone's top-left, limited to the zone.  It is
    // both sent in the cmd and put into touchActions for TOUCHED_COL /
    // TOUCHED_ROW, which do not add the zone's offset, so an action written as
    // offset(TOUCHED_COL, ..) is drawn under the finger wherever the zone is.
    const col = window.pfodWebMouse.touchedColOrRow(x, touchZone.transform.x, touchZone.transform.scale,
      parseFloat(touchZone.xOffset || 0), parseFloat(touchZone.xSize || 1), touchZone.centered);
    const row = window.pfodWebMouse.touchedColOrRow(y, touchZone.transform.y, touchZone.transform.scale,
      parseFloat(touchZone.yOffset || 0), parseFloat(touchZone.ySize || 1), touchZone.centered);

    console.log(`[TOUCH_ZONE} TouchZone activated: cmd=${touchZone.cmd}, touchType=${touchType}`);
    console.log(`[TOUCH_ZONE]  Global coords: (${x}, ${y}), zone offset ${touchZone.xOffset},${touchZone.yOffset} size ${touchZone.xSize}x${touchZone.ySize}, touched col=${col}, row=${row}`);

    // Get the drawing name (the menuDwg this touch belongs to) — set on the
    // per-item canvas proxy by setupMenuCanvasListeners.  The backup object
    // deliberately carries no drawingName field (see redraw.makeBackup).
    const drawingName = this._menuDrawingName;

    // Check for touchActionInput first - it runs before other touchActions.
    // touchActionBackups may legitimately be null here — handleMouseDown
    // only creates one when this zone actually has a touchAction/
    // touchActionInput, so "no backup" just means "neither exists".
    const backupForActivation = window.pfodWebMouse.touchActionBackups;
    const touchActionInput = backupForActivation
      ? (backupForActivation.allTouchActionInputsByCmd[drawingName] || {})[touchZone.cmd]
      : undefined;
    if (touchActionInput) {
      console.log(`[TOUCH_ACTION_INPUT] Found touchActionInput for cmd=${touchZone.cmd}`);
      window.pfodWebMouse.executeTouchActionInput.call(this, drawingName, touchZone.cmd, touchActionInput, col, row, touchType, touchZone.parentDrawingName);
      return; // touchActionInput handles its own execution flow
    }

    // Execute touchAction if it exists for this cmd clears before starting
    window.pfodWebMouse.executeTouchAction.call(this, drawingName, touchZone.cmd, col, row, touchType);
    if (sendMsg) {
      // Build the command for the touchZone event
      // For touchZone actions, include col, row, touchType inside the command
      // Use dynamic identifier from calling context (this.currentIdentifier)
      const identifier = this.currentIdentifier;
      let touchZoneCmd = `{${identifier}~${touchZone.cmd}\`${col}\`${row}\`${touchType}}`;

      // Add the version of the drawing that owns the touchZone, as pfodApp does
      touchZoneCmd = window.pfodWebMouse.addDwgVersion.call(this, touchZone.parentDrawingName, touchZoneCmd);

      console.log(`[TOUCH_ACTION_QUEUE] command: ${touchZoneCmd}`);

      // Set up request options - will be corrected by addToRequestQueue for cross-origin
      const options = {
        headers: {
          'Accept': 'application/json',
          'X-Requested-With': 'XMLHttpRequest'
        },
        mode: 'same-origin',
        credentials: 'same-origin',
        cache: 'no-cache'
      };

      // Add to the request queue with touchZone info for drag optimization.
      // sourceDwgName is the drawing the touched zone belongs to (stamped as
      // parentDrawingName when its drawing's response was processed).  The
      // response's dwg update carries no drawing identity and the cmd only
      // names the menu item, so the request carries the source dwg for the
      // response to be applied to.
      this.addToRequestQueue(touchZoneCmd, options, {
        cmd: touchZone.cmd,
        filter: touchType,
        sourceDwgName: touchZone.parentDrawingName
      }, 'touch');
    }
  },

  // Execute touchAction when touchZone is activated
  executeTouchAction: function(drawingName, cmd, col, row, touchType) {
    console.info(`[TOUCH_ACTION] executeTouchAction Checking for touchAction: drawing=${drawingName}, cmd=${cmd} touchType=${touchType}`);

    // REQUIREMENT: Always start from basic (untouched) drawing
    // Only make backup once - don't restore during drag operations

    // Get the touchAction for this cmd from merged data. touchActionBackups
    // may legitimately be null here — handleMouseDown only creates one
    // when this zone actually has a touchAction/touchActionInput, so "no
    // backup" just means there's nothing to find.
    const touchActionsByCmdForDwg = window.pfodWebMouse.touchActionBackups
      ? (window.pfodWebMouse.touchActionBackups.allTouchActionsByCmd[drawingName] || {})
      : {};
    console.info(`[TOUCH_ACTION] Available touchActions for "${drawingName}":`, Object.keys(touchActionsByCmdForDwg));
    const touchActions = touchActionsByCmdForDwg[cmd];

    if (!touchActions || touchActions.length === 0) {
      console.info(`[TOUCH_ACTION] No touchAction found for cmd=${cmd}, drawing=${drawingName}`);
      return;
    }

    console.info(`[TOUCH_ACTION] Found touchAction with ${touchActions.length} actions for cmd=${cmd}, touchType=${touchType}`);
    console.info(`[TOUCH_ACTION] TouchActions for cmd=${cmd}:`, touchActions);

    

    // Get the backup before creating the pseudo response
    const backup = window.pfodWebMouse.touchActionBackups;
    console.info(`[TOUCH_ACTION] Backup exists:`, !!backup);
    if (backup) {
      const dwg = drawingName;
      console.info(`[TOUCH_ACTION] Backup contains for "${dwg}": unindexed=${backup.allUnindexedItems?.[dwg]?.length || 0}, indexed=${Object.keys(backup.allIndexedItemsByNumber?.[dwg] || {}).length}, touchZones=${Object.keys(backup.allTouchZonesByCmd?.[dwg] || {}).length}`);
    }
    
    // Create a pseudo update response with the touchAction items
    const backupIndexedForDwg = backup.allIndexedItemsByNumber[drawingName] || {};
    // An action that replaces an existing indexed item is drawn at that
    // item's transform and clip region.  Any other action item (new indexed
    // or non-indexed) is drawn at its touchZone's transform and clip region:
    // a touchAction always follows its touchZone with no push/pop between, so
    // that base is the touchZone's (merged, so composed for inserted drawings).
    const touchedZone = (backup.allTouchZonesByCmd[drawingName] || {})[cmd];
    if (!touchedZone) throw new Error(`[TOUCH_ACTION] executeTouchAction: no touchZone "${cmd}" in "${drawingName}" for its touchAction`);
    const pseudoUpdateResponse = {
      pfodDrawing: 'update',
      name: drawingName,
      items: touchActions.map(actionItem => {
        const item = JSON.parse(JSON.stringify(actionItem));

        // An indexed action replaces (or hides/unhides) its indexed item.  A
        // non-indexed one is drawn as an extra item, after the other
        // non-indexed items and under the indexed ones, as pfodApp does
        // (V2_Drawing.reloadImageDwgForAction: getIdxInt() == 0 ->
        // addMergedNonIdxDwgUpdate; DrawingUtils draws non-idx first).
        // hide/unhide/erase without an idx target a cmd or a drawing, not a
        // shape, so they are not drawn.  An idx of 0 means no index, as in
        // pfodApp (getIdxInt() == 0); the translator gives an item without one
        // idx 0.  An indexed action with no item at that index is drawn as a
        // new indexed item, as pfodApp's addMergedDwgUpdate put()s it anyway —
        // except hide/unhide, which have nothing to act on.  A non-indexed
        // insertDwg is skipped, as addMergedNonIdxDwgUpdate skips
        // V2_ImageDwgUpdate.  See below for which transform each action
        // is drawn at.
        let backupIndexedItem = null;
        if (item.idx) {
          backupIndexedItem = backupIndexedForDwg[item.idx];
          if (!backupIndexedItem) {
            if (item.type === 'hide' || item.type === 'unhide') {
              console.info(`[TOUCH_ACTION] ${item.type} touchAction but no dwg item for this index`, JSON.stringify(item,null,2));
              return null;
            }
            console.info(`[TOUCH_ACTION] No dwg item for this index - adding the touchAction as a new indexed item`, JSON.stringify(item,null,2));
          } else {
            console.info(`[TOUCH_ACTION] Processing touchAction to update `, JSON.stringify(backupIndexedItem,null,2));
          }
        } else if (item.type === 'hide' || item.type === 'unhide' || item.type === 'erase' || item.type === 'insertDwg') {
          console.info(`[TOUCH_ACTION] Skipping non-indexed ${item.type} touchAction`, JSON.stringify(item,null,2));
          return null;
        }
        {

          // Apply special touchZone values if they exist (support both string and numeric formats)
          if (item.xOffset === 'COL' || item.xOffset === TouchZoneSpecialValues.TOUCHED_COL) {
            item.xOffset = col;
            console.info(`[TOUCH_ACTION] Replaced xOffset COL with ${col}`);
          } else if (item.xOffset === 'ROW' || item.xOffset === TouchZoneSpecialValues.TOUCHED_ROW) {
            item.xOffset = row;
            console.info(`[TOUCH_ACTION] Replaced xOffset ROW with ${row}`);
          }
          if (item.yOffset === 'ROW' || item.yOffset === TouchZoneSpecialValues.TOUCHED_ROW) {
            item.yOffset = row;
            console.info(`[TOUCH_ACTION] Replaced yOffset ROW with ${row}`);
          } else if (item.yOffset === 'COL' || item.yOffset === TouchZoneSpecialValues.TOUCHED_COL) {
            item.yOffset = col;
            console.info(`[TOUCH_ACTION] Replaced yOffset COL with ${col}`);
          }

                    // Apply special touchZone values if they exist (support both string and numeric formats)
          if (item.xSize === 'COL' || item.xSize === TouchZoneSpecialValues.TOUCHED_COL) {
            item.xSize = col;
            console.info(`[TOUCH_ACTION] Replaced xSize COL with ${col}`);
          } else if (item.xSize === 'ROW' || item.xSize === TouchZoneSpecialValues.TOUCHED_ROW) {
            item.xSize = row;
            console.info(`[TOUCH_ACTION] Replaced xSize ROW with ${row}`);
          }
          if (item.ySize === 'ROW' || item.ySize === TouchZoneSpecialValues.TOUCHED_ROW) {
            item.ySize = row;
            console.info(`[TOUCH_ACTION] Replaced ySize ROW with ${row}`);
          } else if (item.ySize === 'COL' || item.ySize === TouchZoneSpecialValues.TOUCHED_COL) {
            item.ySize = col;
            console.info(`[TOUCH_ACTION] Replaced ySize COL with ${col}`);
          }

          // Apply special touchZone values for intValue if item is a value type
          if (item.type === 'value' && item.intValue !== undefined) {
            if (item.intValue === 'COL' || item.intValue === TouchZoneSpecialValues.TOUCHED_COL) {
              item.intValue = col;
              console.info(`[TOUCH_ACTION] Replaced intValue COL with ${col}`);
            } else if (item.intValue === 'ROW' || item.intValue === TouchZoneSpecialValues.TOUCHED_ROW) {
              item.intValue = row;
              console.info(`[TOUCH_ACTION] Replaced intValue ROW with ${row}`);
            }
          }

          // An action that replaces an existing indexed item keeps that item's
          // transform and clip region, so it stays where the item was drawn
          // (e.g. a label outside the touchZone's pushZero is not moved/scaled
          // by that pushZero).  A new indexed item or a non-indexed action is
          // drawn at its touchZone's transform and clip region (see above).
          const placedBy = backupIndexedItem || touchedZone;
          item.transform = placedBy.transform;
          item.clipRegion = placedBy.clipRegion;

          console.info(`[TOUCH_ACTION] Processing touchAction as pseudo update `, JSON.stringify(item,null,2));
          return item;
        }
      }).filter(item => item !== null)
    };

    console.info(`[TOUCH_ACTION] Processing touchAction as pseudo update with ${pseudoUpdateResponse.items.length} items`);

    // Create a working copy of the menuDwg's merged backup to apply touchAction
    // changes, then hand it to the renderer.  Field names match what
    // Redraw.redrawWithWorkingCopy expects (flat allXXX, single drawing).
    const workingCopy = {
      allUnindexedItems:       JSON.parse(JSON.stringify(backup.allUnindexedItems[drawingName]         || [])),
      allIndexedItemsByNumber: JSON.parse(JSON.stringify(backup.allIndexedItemsByNumber[drawingName]   || {})),
      allTouchZonesByCmd:      JSON.parse(JSON.stringify(backup.allTouchZonesByCmd[drawingName]        || {}))
    };
    console.log(`[TOUCH_ACTION_DEBUG] Created working copy for "${drawingName}" - unindexed: ${workingCopy.allUnindexedItems.length}, indexed keys: [${Object.keys(workingCopy.allIndexedItemsByNumber).join(', ')}], touchZones: [${Object.keys(workingCopy.allTouchZonesByCmd).join(', ')}]`);


    // Apply touchAction changes to the working copy using the processed items from pseudoUpdateResponse
    pseudoUpdateResponse.items.forEach(processedItem => {
      console.info(`[TOUCH_ACTION] Applying processed item to working copy:`, JSON.stringify(processedItem, null, 2));

      // Handle hide/unhide items specially - they modify target item visibility instead of replacing the item
      if (processedItem.idx) { // idx 0 = no index, as above
        if (processedItem.type === 'hide' || processedItem.type === 'unhide') {
          const targetItem = workingCopy.allIndexedItemsByNumber[processedItem.idx];
          if (targetItem) {
            const newVisible = (processedItem.type === 'unhide');
            console.info(`[TOUCH_ACTION] ${processedItem.type === 'unhide' ? 'Unhiding' : 'Hiding'} item ${processedItem.idx}: setting visible from ${targetItem.visible} to ${newVisible}`);
            targetItem.visible = newVisible;
          } else {
            console.info(`[TOUCH_ACTION] ${processedItem.type} operation: No item found with idx=${processedItem.idx} to ${processedItem.type === 'unhide' ? 'unhide' : 'hide'}`);
          }
        } else {
          // Normal item replacement for non-hide/unhide items
          workingCopy.allIndexedItemsByNumber[processedItem.idx] = processedItem;
          console.info(`[TOUCH_ACTION] Updated working copy indexed item ${processedItem.idx} with processed touchAction item`);
          console.log(`[TOUCH_ACTION_DEBUG] Working copy item ${processedItem.idx} after update:`, JSON.stringify(workingCopy.allIndexedItemsByNumber[processedItem.idx], null, 2));
        }
      } else {
        // Non-indexed action: an extra unindexed item, drawn after the other
        // unindexed items and under the indexed ones (redrawCanvasImpl), as
        // pfodApp's addMergedNonIdxDwgUpdate does.  The working copy is
        // thrown away on the reply (touchActionBackups restore), so it
        // is gone once the touch's reply arrives, as in pfodApp.
        workingCopy.allUnindexedItems.push(processedItem);
        console.info(`[TOUCH_ACTION] Added non-indexed touchAction ${processedItem.type} to working copy as an extra item`);
      }
    });


    // Trigger a redraw to show the touchAction effects using the new direct redraw method
    console.info(`[TOUCH_ACTION] Triggering redraw to display touchAction effects using working copy`);
    console.info(`[TOUCH_ACTION] Working copy contains: unindexed=${workingCopy.allUnindexedItems.length}, indexed=${Object.keys(workingCopy.allIndexedItemsByNumber).length}, touchZones=${Object.keys(workingCopy.allTouchZonesByCmd).length}`);
    this.redraw.redrawWithWorkingCopy(workingCopy, drawingName);
    console.info(`[TOUCH_ACTION] Redraw completed`);
  },

  // Execute touchActionInput - opens text dialog and handles response
  // zoneDrawingName is the drawing that owns the touchZone (its
  // parentDrawingName), whose version the cmd is sent with, as pfodApp does.
  executeTouchActionInput: function(drawingName, cmd, touchActionInput, col, row, touchType, zoneDrawingName) {
    console.log(`[TOUCH_ACTION_INPUT] Executing touchActionInput: cmd=${cmd}, prompt="${touchActionInput.prompt}", textIdx=${touchActionInput.textIdx}`);

    // Get initial text from textIdx if specified
    let initialText = '';
    if (touchActionInput.textIdx !== undefined && touchActionInput.textIdx !== null) {
      const indexedItems = window.pfodWebMouse.touchActionBackups.allIndexedItemsByNumber[drawingName] || {};
      const item = indexedItems[touchActionInput.textIdx];
      if (item && (item.type === 'label' || item.type === 'value')) {
        if (item.type === 'label') {
          // Generate label text using same utility as drawLabel and displayTextUtils
          initialText = addFormattedValueToText(item.text || '', item);
        } else if (item.type === 'value') {
          // For value items, get the displayed text (prefix + scaled value + units)
          const prefix = substituteUnsupportedUnitsGlyphs(item.text || '');
          const intValue = parseFloat(item.intValue || 0);
          const min = parseFloat(item.min || 0);
          const max = parseFloat(item.max || 1);
          const displayMin = parseFloat(item.displayMin || 0.0);
          const displayMax = parseFloat(item.displayMax || 1.0);
          const decimals = parseInt(item.decimals || 2);
          const units = substituteUnsupportedUnitsGlyphs(item.units || '');

          // Calculate scaled value using same logic as drawValue
          let maxMin = max - min;
          if (maxMin === 0) maxMin = 1;
          const scaledValue = (intValue - min) * (displayMax - displayMin) / maxMin + displayMin;

          initialText = prefix + printFloatDecimals(scaledValue, decimals) + units;
        }
        console.log(`[TOUCH_ACTION_INPUT] Retrieved initial text from textIdx ${touchActionInput.textIdx} (${item.type}): "${initialText}"`);
      } else {
        console.log(`[TOUCH_ACTION_INPUT] textIdx ${touchActionInput.textIdx} not found or not label/value, using blank text`);
      }
    }

    // Create and show text input dialog with formatting options
    const formatOptions = {
      fontSize: touchActionInput.fontSize,
      color: touchActionInput.color,
      backgroundColor: touchActionInput.backgroundColor
    };
    console.log(`[TOUCH_ACTION_INPUT] Format options:`, formatOptions);

    // Set flag to indicate touchActionInput dialog is open
    window.pfodWebMouse.touchActionInputOpen = true;
    console.log(`[TOUCH_ACTION_INPUT] Set touchActionInputOpen flag to true`);

    window.pfodWebMouse.showTextInputDialog.call(this, touchActionInput.prompt, initialText, formatOptions, (result, text) => {
      console.log(`[TOUCH_ACTION_INPUT] Dialog result: ${result}, text: "${text}"`);

      // Clear the dialog flag now that dialog has closed and we're processing the result
      window.pfodWebMouse.touchActionInputOpen = false;
      console.log(`[TOUCH_ACTION_INPUT] Cleared touchActionInputOpen flag`);

      if (result === 'ok') {
        // Build command with the edited text included
        // For touchActionInput, include col, row, touchType, and editedText inside the command
        // Use dynamic identifier from calling context (this.currentIdentifier)
        const identifier = this.currentIdentifier;
        let touchZoneCmd = `{${identifier}~${cmd}\`${col}\`${row}\`${touchType}~${text}}`;

        // Add the version of the drawing that owns the touchZone, as pfodApp does
        touchZoneCmd = window.pfodWebMouse.addDwgVersion.call(this, zoneDrawingName, touchZoneCmd);

        console.log(`[TOUCH_ACTION_INPUT] command: ${touchZoneCmd}`);
        console.log(`[TOUCH_ACTION_INPUT] Sending request with edited text: ${touchZoneCmd}`);

        // Queue the request with proper headers
        const options = {
          headers: {
            'Accept': 'application/json',
            'X-Requested-With': 'XMLHttpRequest'
          },
          mode: 'same-origin',
          credentials: 'same-origin',
          cache: 'no-cache'
        };
        // sourceDwgName routes the reply to the drawing owning the touchZone,
        // as for a plain touch (handleTouchZoneActivation) and as in pfodApp,
        // which applies it to that drawing (touched.getLoadCmd()).
        this.addToRequestQueue(touchZoneCmd, options, {
          cmd: cmd,
          filter: touchType,
          sourceDwgName: zoneDrawingName
        }, 'touch');

        // After the text input is confirmed, run any other touchActions for this cmd
        // clears before starting to show actions
        window.pfodWebMouse.executeTouchAction.call(this, drawingName, cmd, col, row, touchType);
      } else {
        console.log(`[TOUCH_ACTION_INPUT] User cancelled text input, no request sent`);
        // Resume refresh after dialog closes if mouse is not down
        // The dialog closure does not trigger a mouse event, so we need to manually resume
        if (!this.touchState.isDown) {
          console.log(`[TOUCH_ACTION_INPUT] Resuming refresh after cancel (mouse not down)`);
          this.scheduleNextUpdate();
        } else {
          console.log(`[TOUCH_ACTION_INPUT] Mouse still down after cancel - refresh will resume on mouse up`);
        }
      }
    });
  },

  // Show text input dialog within canvas bounds
  showTextInputDialog: function(prompt, initialText, formatOptions, callback) {
    // Handle the case where formatOptions is actually the callback (backward compatibility)
    if (typeof formatOptions === 'function') {
      callback = formatOptions;
      formatOptions = {};
    }
    console.log(`[DIALOG] showTextInputDialog called with prompt="${prompt}", formatOptions:`, formatOptions);
    // Remove any existing dialog
    window.pfodWebMouse.hideTextInputDialog.call(this);

    // Get canvas bounds for positioning
    const canvasRect = this.canvas.getBoundingClientRect();

    // Calculate dialog position within canvas bounds - reduced width by half
    const dialogWidth = Math.min(250, canvasRect.width * 0.4);
    const dialogHeight = 'auto'; // Let content determine height
    const dialogX = canvasRect.left + (canvasRect.width - Math.min(250, canvasRect.width * 0.4)) / 2;
    const dialogY = canvasRect.top + (canvasRect.height * 0.3); // Position higher for better visibility

    // Create dialog container
    const dialog = document.createElement('div');
    dialog.style.position = 'fixed';
    dialog.style.left = dialogX + 'px';
    dialog.style.top = dialogY + 'px';
    dialog.style.width = dialogWidth + 'px';
    dialog.style.minWidth = '150px';
    dialog.style.maxWidth = '250px';
    dialog.style.height = 'auto';
    dialog.style.minHeight = '150px';
    dialog.style.backgroundColor = '#f0f0f0';
    dialog.style.border = '2px solid #666';
    dialog.style.borderRadius = '8px';
    dialog.style.padding = '15px';
    dialog.style.boxShadow = '0 4px 8px rgba(0,0,0,0.3)';
    dialog.style.zIndex = '1000';
    dialog.style.fontFamily = "'Roboto', Arial, sans-serif";
    dialog.style.fontSize = '14px';

    // Create title with formatting — inline pfod tags (<b>, <i>, <u>, <+N>, <-N>,
    // <colour>, <bw>) embedded in the prompt are parsed by pfodSetFormattedText so a
    // prompt like "A <+3>Large Text" renders mixed-size text.  Only <bg N> is parsed
    // up-front by webTranslator (it sets the title's element background, which has no
    // inline equivalent) and arrives here as formatOptions.backgroundColor.
    const title = document.createElement('div');
    title.style.padding = '10px';
    title.style.marginBottom = '10px';
    title.style.borderRadius = '4px';
    title.style.wordWrap = 'break-word';
    // title.style.color is set below, once contrastHex is resolved.

    console.log(`[DIALOG] Applying formatting options:`, formatOptions);

    // Resolve title background — default white when no <bg N> was supplied
    let titleBgHex = '#ffffff';
    if (formatOptions.backgroundColor !== undefined) {
      try {
        titleBgHex = convertColorToHex(formatOptions.backgroundColor);
        console.log(`[DIALOG] Setting backgroundColor to ${titleBgHex} (from ${formatOptions.backgroundColor})`);
      } catch (error) {
        console.error(`[DIALOG] Error getting backgroundColor hex for ${formatOptions.backgroundColor}:`, error);
      }
    }
    title.style.backgroundColor = titleBgHex;

    // Base text colour for the prompt (also what any inline <bw> tag in the
    // prompt resolves against). Checked against pfodWebDesigner/src/
    // pfodWebMouse.js:1077-1088 (the reference implementation): use the
    // touchActionInput's own declared colour (formatOptions.color) when
    // specified; when it's not, fall back to BLACK_WHITE — an automatic
    // black/white contrast chosen against the title's own background —
    // rather than a hardcoded black. Matches every other item colour
    // field's "unspecified -> BLACK_WHITE" default (see
    // dwgDesigner/dwgValidate.js's DWG_COLOUR_BLACKWHITE).
    let contrastHex;
    try {
      contrastHex = convertColorToHex(
        formatOptions.color !== undefined ? formatOptions.color : -1, titleBgHex);
    } catch (error) {
      console.error(`[DIALOG] Error getting color hex for ${formatOptions.color}:`, error);
      contrastHex = xtermColorToHex(getBlackWhite(titleBgHex));
    }
    // pfodSetFormattedText only applies contrastHex to text covered by an
    // inline <bw> tag (see its own doc comment) — it does NOT set the
    // container's base colour. Every other caller in this codebase
    // (pfodButtonRenderer.js, e.g. lines 331-332, 387-388, 550, 1018)
    // explicitly sets `el.style.color = contrastHex` itself for exactly
    // this reason; missing that step here is why plain (untagged) prompt
    // text stayed hardcoded black regardless of what contrastHex resolved
    // to — invisible on a black/dark background.
    title.style.color = contrastHex;

    // Dialog font-size resolver: pixel-based, matching the dialog's fixed 14 px chrome.
    // (Buttons use the default vw-scaling resolver inside pfodSetFormattedText.)
    const dialogFontResolver = function(deltaSize) {
      return getActualFontSizeForDialog(deltaSize) + 'px';
    };

    // Render prompt with inline format tag support.  An empty / missing prompt is
    // tolerated — pfodSetFormattedText short-circuits on falsy input.
    pfodSetFormattedText(title, prompt, contrastHex, dialogFontResolver);

    dialog.appendChild(title);

    // Create text input
    const input = document.createElement('input');
    input.type = 'text';
    // Auto-unescape the 5 restricted chars ({ } | ` ~) so the user edits the
    // true current text, not escape codes — see escapeDocs.txt and
    // _pfodDwgUnescapeRestrictedChars's own doc comment.
    input.value = _pfodDwgUnescapeRestrictedChars(initialText);
    input.maxLength = 255;
    input.style.width = '100%';
    input.style.padding = '6px';
    input.style.fontSize = '14px';
    input.style.border = '1px solid #ccc';
    input.style.borderRadius = '4px';
    input.style.marginBottom = '10px';
    input.style.boxSizing = 'border-box';
    dialog.appendChild(input);

    // Live \uXXXX -> Unicode-char conversion as the user types, matching
    // String Input screens (pfodInputDisplay.js's _handleInput) — same
    // regex, same cursor-shift compensation for the 6-char->1-char shrink.
    input.addEventListener('input', () => {
      const selStart = input.selectionStart;
      let cursorShift = 0;
      const val = input.value.replace(/\\u([0-9a-fA-F]{4})/g, (match, hex, offset) => {
        const ch = String.fromCodePoint(parseInt(hex, 16));
        if (offset < selStart - cursorShift) {
          cursorShift += 5; // match.length(6) - ch.length(1)
        }
        return ch;
      });
      if (val !== input.value) {
        input.value = val;
        const newCursor = Math.max(0, selStart - cursorShift);
        input.setSelectionRange(newCursor, newCursor);
      }
    });

    // Create button container
    const buttonContainer = document.createElement('div');
    buttonContainer.style.display = 'flex';
    buttonContainer.style.gap = '10px';
    buttonContainer.style.justifyContent = 'space-between';

    // Create cancel button
    const cancelButton = document.createElement('button');
    cancelButton.textContent = 'Cancel';
    cancelButton.style.padding = '8px 16px';
    cancelButton.style.border = '1px solid #666';
    cancelButton.style.borderRadius = '4px';
    cancelButton.style.backgroundColor = 'white';
    cancelButton.style.color = '#000';
    cancelButton.style.cursor = 'pointer';
    cancelButton.style.fontSize = '10px';

    // Create OK button with tick and blue background
    const okButton = document.createElement('button');
    okButton.textContent = '✓ OK';
    okButton.style.padding = '8px 16px';
    okButton.style.border = '1px solid #0066cc';
    okButton.style.borderRadius = '4px';
    okButton.style.backgroundColor = '#0066cc';
    okButton.style.color = 'white';
    okButton.style.cursor = 'pointer';
    okButton.style.fontSize = '10px';

    buttonContainer.appendChild(cancelButton);
    buttonContainer.appendChild(okButton);
    dialog.appendChild(buttonContainer);

    // Event handlers
    const handleOk = () => {
      // Auto-escape the 5 restricted chars ({ } | ` ~) before sending, per
      // escapeDocs.txt — unlike plain String Input screens, TouchActionInput
      // dialogs escape the user's typed text automatically.
      const text = _pfodDwgEscapeRestrictedChars(input.value);
      window.pfodWebMouse.hideTextInputDialog.call(this);
      callback('ok', text);
    };

    const handleCancel = () => {
      window.pfodWebMouse.hideTextInputDialog.call(this);
      callback('cancel', '');
    };

    okButton.addEventListener('click', handleOk);
    cancelButton.addEventListener('click', handleCancel);

    input.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        handleOk();
      }
    });

    // Add to page and focus.
    //
    // focus() must be deferred out of the current event dispatch.  For a
    // TOUCH/DOWN filtered touchZone this dialog is built on the canvas
    // mousedown call stack (handleMouseDown -> handleTouchZoneActivation ->
    // executeTouchActionInput -> here), and the browser applies its own focus
    // change as that mousedown's default action once the handler returns —
    // taking focus straight back off the input.  select() had still marked the
    // text, so the field looked fully selected while keystrokes went nowhere,
    // and the user's first click in it (landing inside that painted selection,
    // where the collapse is deferred to mouseup for a possible text drag) only
    // placed a caret — the next key was then inserted instead of replacing the
    // apparently selected text.  UP / CLICK / PRESS filtered zones open the
    // dialog after the mousedown default action has already run, so they focus
    // correctly either way and the deferral is a no-op for them.  Same deferral
    // the other dialogs in this codebase use (connectionManager.js:135,
    // messageViewer.js:1020).
    document.body.appendChild(dialog);
    setTimeout(() => {
      input.focus();
      input.select();
    }, 0);

    // Store reference
    this.textInputDialog = dialog;
  },

  // Hide text input dialog
  hideTextInputDialog: function() {
    if (this.textInputDialog) {
      document.body.removeChild(this.textInputDialog);
      this.textInputDialog = null;
    }
    // DO NOT clear touchActionInputOpen flag here - it will be cleared in the callback handler
    // This allows flag to remain true while switching between dialogs
  },


};