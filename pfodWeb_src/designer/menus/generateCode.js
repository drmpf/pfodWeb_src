/*
 * designer/menus/generateCode.js
 *
 * Handler for the 'l' (EM_GENERATE_CODE_CMD) button on the editMenu
 * screen.  Generates a 3-file Arduino sketch ZIP:
 *   <name>/<name>.ino        — Serial setup, loop(), closeConnection()
 *   <name>/pfodMainMenu.h    — typedefs and forward declarations (static)
 *   <name>/pfodMainMenu.cpp  — sendMainMenu / sendMainMenuUpdate /
 *                               handle_pfodMainMenu (fully generated)
 *
 * The ZIP uses STORE compression (no deflate) so no external library
 * is needed.  CRC-32 is computed from scratch.
 *
 * Globals required at call time:
 *   DesignerEditPrompt.buildPromptScreenFormat()
 *   DesignerEditChart.buildChartMsgForCode()
 *   designerItemPrefix()     (formats.js)
 *   designerInlineFormat()   (formats.js)
 *   PFOD_EMPTY               (dispatch.js)
 *   CHART_DATA_INTERVALS / CHART_DATA_INTERVAL_LABELS (state.js)
 *
 * (c)2026 Forward Computing and Control Pty. Ltd.
 */

const DesignerGenerateCode = (() => {

  // ── C++ string escaping ──────────────────────────────────────────
  // Escapes a string for use inside an Arduino F("...") literal.

  function _cppStr(s) {
    return (s || '')
      .replace(/\\/g, '\\\\')
      .replace(/"/g,  '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '');
  }

  // ── Effective item formats ───────────────────────────────────────
  // bgColour/fontColour fall back to the parent menu's promptFormat
  // when the item leaves them null (same rule as previewMenu.js).

  function _effectiveFmt(itemFormats, promptFormat) {
    return {
      fontSize:   itemFormats.fontSize,
      bold:       itemFormats.bold,
      italic:     itemFormats.italic,
      underline:  itemFormats.underline,
      flash:      itemFormats.flash,
      sound:      itemFormats.sound,
      fontColour: itemFormats.fontColour !== null ? itemFormats.fontColour : promptFormat.fontColour,
      bgColour:   itemFormats.bgColour   !== null ? itemFormats.bgColour   : promptFormat.bgColour,
    };
  }

  // ── C++ identifier sanitizer ─────────────────────────────────────
  // Replaces any non-alphanumeric character with '_' and prepends '_'
  // if the first character would be a digit.

  function _cppId(s) {
    let id = (s || '').replace(/[^A-Za-z0-9]/g, '_');
    if (id && /^[0-9]/.test(id)) id = '_' + id;
    return id;
  }

  // ── Stable, type-based code identifiers ──────────────────────────
  // Every generated var/method name used to be derived from the item's
  // own TEXT (via autoCmd -- see state.js's _makeAutoCmd), so editing a
  // label changed the generated name and silently orphaned any code the
  // user had written against the old one. Names are now derived only
  // from the item's TYPE plus its persisted `codeVarNo` (1 == no suffix,
  // e.g. plain "button"; 2, 3, ... == "_2", "_3", ...; 0 is never valid)
  // -- a dedup number assigned ONCE, the first time "Generate Code" runs on
  // that item, and stuck to it from then on via state.save()/the design
  // JSON (see state.js's DesignerState.assignCodeVarNos). That's what
  // makes this stable against BOTH a label edit AND the item being
  // moved/reordered -- a per-generation tree-walk assignment (the first
  // version of this fix) was stable against the former but not the
  // latter, since reordering changed traversal order and so which
  // number each item landed on. The current label text is preserved as
  // a trailing comment on each declaration instead (see the call
  // sites), which updates every regeneration without touching the name.
  const _TYPE_BASE_PREFIX = Object.freeze({
    onoff:        'onOffOut',
    onoffdisplay: 'onOffIn',
    pwm:          'sliderIO',
    datadisplay:  'sliderDisplay',
    chart:        'chart',
    button:       'button',
    label:        'label',
    drawing:      'dwg',
    submenu:      'submenu',
  });

  /// @param {string} type
  /// @param {number}  codeVarNo  1 == no suffix; 0 is never valid (see
  ///        state.js's DesignerState.assignCodeVarNos/_parseItemTolerant)
  /// @returns {string} e.g. ('button', 1) -> 'button', ('button', 3) -> 'button_3'
  function _baseNameFor(type, codeVarNo) {
    const prefix = _TYPE_BASE_PREFIX[type] || _cppId(type) || 'item';
    return codeVarNo === 1 ? prefix : prefix + '_' + codeVarNo;
  }

  /// Ensures every item in the whole design tree has a persisted
  /// codeVarNo (assigning+saving any missing ones), then reads it back
  /// off each item -- the ACTUAL "Generate Code" path, so this is the
  /// only place a codeVarNo gets assigned/persisted. See _previewBaseName
  /// for the non-mutating version used by edit-screen previews.
  /// @param {object} state
  /// @returns {Map<object, string>} item -> base identifier
  function _collectBaseNames(state) {
    state.assignCodeVarNos();
    const out = new Map();
    for (const item of state.getAllItems()) {
      out.set(item, _baseNameFor(item.type, item.codeVarNo));
    }
    return out;
  }

  /// Non-mutating preview of an item's base identifier, for editMenuItem.js/
  /// editChart.js's "no I/O pins defined" placeholder toggle -- never calls
  /// state.assignCodeVarNos(), so merely viewing an edit screen never
  /// assigns/persists a codeVarNo (only "Generate Code" does, via
  /// _collectBaseNames above). If `item` doesn't have one yet, shows what
  /// WOULD be assigned next time Generate Code runs -- which can turn out
  /// different if some OTHER item of the same type gets Generate-Code'd
  /// first in the meantime.
  /// @param {object} item
  /// @param {object} state
  function _previewBaseName(item, state) {
    if (Number.isInteger(item.codeVarNo) && item.codeVarNo >= 1) {
      return _baseNameFor(item.type, item.codeVarNo);
    }
    let max = 0;
    for (const it of state.getAllItems()) {
      if (it.type !== item.type || !(Number.isInteger(it.codeVarNo) && it.codeVarNo >= 1)) continue;
      if (it.codeVarNo > max) max = it.codeVarNo;
    }
    return _baseNameFor(item.type, max + 1);
  }

  /// @param {object} item
  /// @param {Map} baseNames  _collectBaseNames(state) result
  function _itemBase(item, baseNames) {
    return baseNames.get(item) || _cppId(item.type || 'item');
  }

  // ── Per-item action hooks ────────────────────────────────────────
  // Every onoff/pwm/button/chart item owned directly by one generated
  // class (pfodMainMenu, or a SubMenu_<ident>) gets its own virtual hook
  // method — the mechanical dispatch calls it, its default body holds
  // exactly what today's flat generator already inlines there (pin
  // writes / placeholder response / plot-var assignment). Named from the
  // item's own stable base identifier (see _collectBaseNames), never
  // from its label text, so it survives label edits unchanged.
  //
  // @param {object[]} items  this level's own items (not descendants)
  // @param {Map} baseNames  _collectBaseNames(state) result
  // @returns {Map<object, string>} item -> hook method name, for every
  //          onoff/pwm/button/chart item in `items`
  function _computeHookNames(items, baseNames) {
    const names = new Map();
    for (const item of items) {
      if (item.type === 'onoff' || item.type === 'pwm') {
        names.set(item, _itemBase(item, baseNames) + '_Changed');
      } else if (item.type === 'button') {
        names.set(item, _itemBase(item, baseNames) + '_Pressed');
      } else if (item.type === 'chart') {
        names.set(item, _chartPrefix(item, baseNames) + '_readPlotData');
      }
    }
    return names;
  }

  /// Shortened current label text for a declaration's trailing comment --
  /// capped so one long label can't blow out a single-line comment.
  /// @param {object} item
  /// @param {string} [fallback]  used when item.text is blank
  /// Makes user text safe to place inside a generated single-line // comment:
  /// every run of \r and/or \n becomes one space, and every \ becomes /.
  /// A raw newline would end the comment and leave the rest of the text on
  /// the next line as (invalid) code, e.g. an onoff item's lowText
  /// "On\n<-3>Turns off after 10sec". A \ that ends up last on the line
  /// (optionally followed by spaces) is a line continuation, which silently
  /// joins the NEXT generated line into the comment.
  /// @param {string} s  user text (item text, lowText, highText, ...)
  /// @returns {string} the text on one line, with no backslashes
  function _commentText(s) {
    return String(s).replace(/[\r\n]+/g, ' ').replace(/\\/g, '/');
  }

  function _labelComment(item, fallback) {
    const label = (item.text || '').replace(/\n/g, ' ').trim() || fallback || item.type;
    return _cppStr(label.substring(0, 40));
  }

  /// Comment prefix identifying which sub-menu a declaration belongs to --
  /// blank at the main-menu level. Passed down through _generateSubMenuFiles
  /// so a user scanning a flat list of type+number identifiers (e.g.
  /// button_3_Cmd) in pfodMainMenu.h/SubMenu_*.h can still tell which menu
  /// screen it's on.
  /// @param {string} [subMenuLabel]  the owning sub-menu's own (shortened)
  ///        prompt text, or '' at the main-menu level
  function _subMenuNote(subMenuLabel) {
    return subMenuLabel ? 'sub-menu \'' + subMenuLabel + '\' -- ' : '';
  }

  /// Protected virtual-hook declaration lines for a class's .h — one per
  /// entry in `hookNames` (computed via _computeHookNames on the SAME
  /// `items` array, so every item that needs a hook has one). Each line
  /// carries the item's current label text as a trailing comment -- the
  /// method name itself no longer does, now that it's type+number based.
  /// @param {string} [subMenuLabel]  see _subMenuNote
  function _declareHookLines(items, hookNames, subMenuLabel) {
    const note = _subMenuNote(subMenuLabel);
    let out = '';
    for (const item of items) {
      const name = hookNames.get(item);
      if (!name) continue;
      const label = _labelComment(item);
      if (item.type === 'onoff' || item.type === 'pwm') {
        out += '    virtual void ' + name + '(int value); // ' + note + item.type + ' -- \'' + label + '\'\n';
      } else if (item.type === 'button') {
        out += '    virtual void ' + name + '(pfodParser &parser); // must send a pfod response -- ' + note + 'button -- \'' + label + '\'\n';
      } else if (item.type === 'chart') {
        out += '    virtual void ' + name + '(); // ' + note + 'chart -- \'' + label + '\'\n';
      }
    }
    return out;
  }

  // ── Generated-file header ────────────────────────────────────────
  // Every generated file (.ino, .h, .cpp, per-drawing .h/.cpp) opens with
  // the same "// Board: .../// Connection: .../* Code generated by ... */"
  // block identifying the target — shared here so the five generators
  // below stay in sync.

  function _connectionStr(state) {
    // "Non-Arduino CPP code" never calls Serial.begin()/equivalent itself
    // (see variants/nonArduinoCpp/target_Stream.{h,cpp} — the user's own
    // UART setup happens inside target_Stream::begin()), so stating a baud
    // rate here would claim a fact the generated code doesn't establish.
    if (state.connection === 'serial' && state.board.family !== 'nonArduinoCpp') {
      return 'Serial @ ' + state.baud + ' baud';
    }
    return state.connection === 'serial' ? 'Serial' : (state.connection || 'serial');
  }

  function _fileHeader(state) {
    return '// Board: ' + state.board.name + '\n' +
           '// Connection: ' + _connectionStr(state) + '\n' +
           '\n' +
           '/* Code generated by pfodWeb ' + window.JS_VERSION + '\n' +
           ' * (c)2026 Forward Computing and Control Pty. Ltd.\n' +
           ' * NSW Australia, www.forward.com.au\n' +
           ' * This code is not warranted to be fit for any purpose. You may only use it at your own risk.\n' +
           ' * This generated code may be freely used for both private and commercial use\n' +
           ' * provided this copyright is maintained.\n' +
           ' */\n';
  }

  // ── C++ variable name helpers ────────────────────────────────────
  // All five take the ITEM (never its autoCmd/text) plus the
  // _collectBaseNames(state) Map, so the name is purely type+number
  // based -- see the "Stable, type-based code identifiers" section above.

  function _cmdVarName(item, baseNames) {
    return _itemBase(item, baseNames) + '_Cmd';
  }

  function _intVarName(item, baseNames) {
    return _itemBase(item, baseNames) + '_var';
  }

  function _pinConstName(item, baseNames) {
    return _itemBase(item, baseNames) + '_pin';
  }

  /// C++ name prefix for a chart's plotting variables/functions —
  /// e.g. base 'chart_2' yields plot vars chart_2_plot_1_var, fn
  /// chart_2_sendData.
  function _chartPrefix(item, baseNames) {
    return _itemBase(item, baseNames);
  }

  /// Render a plot display max/min string as a C++ float literal —
  /// '10' → '10.0', '1.25' → '1.25', unparsable → '0.0'.
  function _floatLit(s) {
    const f = parseFloat(s);
    if (isNaN(f)) return '0.0';
    return Number.isInteger(f) ? f + '.0' : String(f);
  }

  /// Indent of the "} else if" lines in a dispatch chain, which depends
  /// only on how deeply the chain is nested in its own function:
  ///
  ///   pfodMainMenu::handle()      chain is inside `if (cmd != 0) {`,
  ///                               so `if ('.' == cmd) {` is at 4 -- the
  ///                               default.
  ///   SubMenu_<x>::handleCmd()    `if (false) {` is at the function's own
  ///                               top level, so the chain is at 2, which
  ///                               is where handleCmd's own child-sub-menu
  ///                               delegation branches already sit.
  ///
  /// Branch bodies go two columns further in than whatever this returns.
  /// @param {object} ctx  dispatch context; ctx.indent overrides the default
  function _branchIndent(ctx) {
    return (ctx && ctx.indent !== undefined) ? ctx.indent : '    ';
  }

  /// Emit the handle_pfodMainMenu dispatch branch for a chart button —
  /// prints the {= plot message head, a conditional ~C (clear collected
  /// data after reconnect, set by the {@} handler), then the column/plot
  /// body.  Plot CSV data is sent separately by <prefix>_sendData().
  /// @param {object} item     chart item
  /// @param {string} comment  trailing comment for the else-if line
  /// @param {string} context  second comment line (menu location), or ''
  /// @param {string} ind      indent of the "} else if" line (see _branchIndent)
  /// @param {Map}    baseNames  _collectBaseNames(state) result
  function _chartDispatchBranch(item, comment, context, ind, baseNames) {
    const msg = DesignerEditChart.buildChartMsgForCode(item);
    const b = ind + '  ';  // branch body
    let out = ind + '} else if(parser.cmdEquals(' + _cmdVarName(item, baseNames) + ')) { ' + comment + '\n';
    if (context) out += b + context + '\n';
    out += b + '// return plotting msg.\n';
    out += b + 'parser.print(F("' + _cppStr(msg.head) + '"));\n';
    out += b + 'if (clearPlot) {\n';
    out += b + '  clearPlot = false;\n';
    out += b + '  parser.print(F("~C"));\n';
    out += b + '}\n';
    out += b + 'parser.print(F("' + _cppStr(msg.body) + '"));\n';
    return out;
  }

  // ── Shared per-item mechanical dispatch branch ───────────────────
  // One item -> one "} else if(parser.cmdEquals(...)) { ... }" branch
  // (never opens/closes its OWN outer braces -- callers chain these
  // together, exactly like the existing giant if/else chain already
  // does). Used identically by pfodMainMenu::handle() and every
  // SubMenu_<ident>::handleCmd() -- ctx carries the few things that
  // differ between a top-level `handle()` (void, local `long
  // pfodLongRtn`) and a sub-menu `handleCmd()` (returns bool, receives
  // `long *pfodLongRtn` from its caller).
  //
  // @param {object} item
  // @param {object} ctx  { indent, longRtnAddr, longRtnDeref, sendUpdateCall,
  //                        returnTrue, hookNames, chartContext, baseNames }
  // @param {Map} submenuNames  _collectSubMenuNames(state) result
  function _itemDispatchBranch(item, ctx, submenuNames) {
    const baseNames = ctx.baseNames;
    const label = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || item.type);
    // Where the chain sits in its function decides the indent, and the two
    // callers sit at different depths: handle()'s chain is nested inside
    // `if (cmd != 0) {`, while handleCmd()'s `if (false) {` is at the
    // function's own top level. ctx.indent is the column of the
    // "} else if" line; bodies go two further in.
    const ind = _branchIndent(ctx);
    const b = ind + '  ';
    const returnTrue = ctx.returnTrue || '';
    // How a branch is closed off. A sub-menu's handleCmd() must report that
    // it consumed the cmd, so its branches end with an indented
    // "return true;" and butt straight up against the next "} else if".
    // pfodMainMenu::handle() returns void and has nothing to report, so its
    // branches end with a blank line instead, which is what separates them.
    // One or the other -- never both, or the sub-menu gets a stray blank
    // line before its closing brace.
    const endBranch = returnTrue ? b + returnTrue : '\n';
    let out = '';
    if (item.type === 'onoff') {
      const intVar = _intVarName(item, baseNames);
      const hookName = ctx.hookNames.get(item);
      out += ind + '} else if(parser.cmdEquals(' + _cmdVarName(item, baseNames) + ')) { // user moved slider -- \'' + label + '\'\n';
      out += b + 'parser.parseLong(pfodFirstArg,' + ctx.longRtnAddr + '); // parse first arg as a long\n';
      if (item.pin && item.pin.invertOutput) {
        out += b + intVar + ' = swap01((int)' + ctx.longRtnDeref + '); // set variable\n';
      } else {
        out += b + intVar + ' = (int)' + ctx.longRtnDeref + '; // set variable\n';
      }
      out += b + hookName + '(' + intVar + '); // virtual hook -- hardware/action handling\n';
      out += b + ctx.sendUpdateCall + '; // always send back a pfod msg otherwise pfodApp will disconnect.\n';
      out += endBranch;
    } else if (item.type === 'pwm') {
      const intVar = _intVarName(item, baseNames);
      const hookName = ctx.hookNames.get(item);
      out += ind + '} else if(parser.cmdEquals(' + _cmdVarName(item, baseNames) + ')) { // user moved slider -- \'' + label + '\'\n';
      out += b + 'parser.parseLong(pfodFirstArg,' + ctx.longRtnAddr + '); // parse first arg as a long\n';
      out += b + intVar + ' = (int)' + ctx.longRtnDeref + '; // set variable\n';
      out += b + hookName + '(' + intVar + '); // virtual hook -- hardware/action handling\n';
      out += b + ctx.sendUpdateCall + '; // always send back a pfod msg otherwise pfodApp will disconnect.\n';
      out += endBranch;
    } else if (item.type === 'button') {
      const hookName = ctx.hookNames.get(item);
      out += ind + '} else if(parser.cmdEquals(' + _cmdVarName(item, baseNames) + ')) { // user pressed -- \'' + label + '\'\n';
      out += b + hookName + '(parser); // virtual hook -- must send a pfod response\n';
      out += endBranch;
    } else if (item.type === 'chart') {
      out += _chartDispatchBranch(item, '// user pressed -- \'' + label + '\'', ctx.chartContext || '', ind, baseNames);
      out += endBranch;
    } else if (item.type === 'label' || item.type === 'onoffdisplay' || item.type === 'datadisplay') {
      out += '//' + ind + '} else if(parser.cmdEquals(' + _cmdVarName(item, baseNames) + ')) { // pfodApp NEVER sends this cmd -- \'' + label + '\'\n';
      out += '\n';
    } else if (item.type === 'submenu' && item.subMenu) {
      const info = submenuNames.get(item);
      const subPrompt = _cppStr((item.subMenu.promptText || '').replace(/\n/g, ' ').trim() || label);
      out += ind + '} else if(parser.cmdEquals(' + _cmdVarName(item, baseNames) + ')) { // user pressed sub-menu button -- \'' + label + '\'\n';
      out += b + 'if (!parser.isRefresh()) {\n';
      out += b + '  ' + _subMenuAccessor(info) + '.sendMenu(parser); // send the sub-menu -- \'' + subPrompt + '\'\n';
      out += b + '} else {\n';
      out += b + '  ' + _subMenuAccessor(info) + '.sendMenuUpdate(parser); // refresh the sub-menu -- \'' + subPrompt + '\'\n';
      out += b + '}\n';
      out += endBranch;
    } else if (item.type === 'drawing') {
      out += ind + '} else if(parser.cmdEquals(' + _dwgCmdVarName(item, baseNames) + ')) { // user touch not handled by dwg -- \'' + label + '\', handle it here\n';
      out += b + '// drawing loadCmd handled internally by get_dwg_xxx().init()\n';
      out += b + '// add touchZone handling here and return response for inputs that return false from processDwgCmds()\n';
      out += b + ctx.sendUpdateCall + '; // always send back a pfod msg otherwise pfodApp will disconnect.\n';
      out += endBranch;
    }
    return out;
  }

  /// Default virtual-hook method BODIES -- exactly the placeholder /
  /// pin-write / pulse-timer code that used to be inlined directly in
  /// the mechanical dispatch branch, now the hook's own body (hardware
  /// side effects live only here, matching generated-code-structure.md's
  /// "where hardware/pin code actually lives" rule -- collapsed into
  /// this one class instead of a separate thin override).
  function _onoffHookBody(item, className, hookName, baseNames) {
    const label = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || item.type);
    let out = 'void ' + className + '::' + hookName + '(int value) { // \'' + label + '\'\n';
    out += '  (void)value;\n';
    if (item.pin && item.pin.name) {
      out += '  ' + _pinWriteFn(item.pin.type) + '(' + _pinConstName(item, baseNames) + ', value); // set output\n';
    }
    if (item.pulse && item.pulse !== 'none') {
      const cmdVar = _cmdVarName(item, baseNames);
      const triggerVal = item.pulse === 'low' ? 0 : 1;
      out += '  if (value == ' + triggerVal + ') {\n';
      out += '    ' + cmdVar + '_pulseStartTime = millis();\n';
      out += '    ' + cmdVar + '_pulseRunning = true;\n';
      out += '  } else {\n';
      out += '    ' + cmdVar + '_pulseRunning = false;\n';
      out += '  }\n';
    }
    out += '}\n\n';
    return out;
  }

  function _pwmHookBody(item, className, hookName, baseNames) {
    const label = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || item.type);
    let out = 'void ' + className + '::' + hookName + '(int value) { // \'' + label + '\'\n';
    out += '  (void)value;\n';
    if (item.pin && item.pin.name) {
      out += '  ' + _pinWriteFn(item.pin.type) + '(' + _pinConstName(item, baseNames) + ', value); // set output\n';
    }
    out += '}\n\n';
    return out;
  }

  function _buttonHookBody(item, className, hookName) {
    const label = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || item.type);
    let out = 'void ' + className + '::' + hookName + '(pfodParser &parser) { // \'' + label + '\'\n';
    out += '  // << add your action code here for this button\n';
    out += '  parser.print(F("{}")); // change this return as needed.\n';
    out += '}\n\n';
    return out;
  }

  /// A plot wired to an input pin reads it here, via the same
  /// <prefix>_plot_<n>_pin constant the pin-settings block already
  /// declares for it (see the chart loop in the pin-constants section) —
  /// without this the constant was emitted but never used, and every plot
  /// got the "replace this Min value" placeholder even when the user had
  /// connected it to an ADC pin.  Plots with no pin keep the placeholder:
  /// their data comes from the user's own loop variables.
  function _chartReadPlotDataHookBody(item, className, hookName, baseNames) {
    const prefix = _chartPrefix(item, baseNames);
    const chartLabel = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || 'chart');
    let out = 'void ' + className + '::' + hookName + '() { // \'' + chartLabel + '\'\n';
    out += '  // assign values to plot variables from your loop variables or read ADC inputs\n';
    for (let n = 1; n <= 3; n++) {
      const p       = item.plots[n - 1];
      const plotVar = prefix + '_plot_' + n + '_var';
      const plotLabel = _cppStr((p.plotLabel || '').replace(/\n/g, ' ').trim() || ('plot ' + n));
      const plotNote = ' // chart \'' + chartLabel + '\' -- plot \'' + plotLabel + '\'';
      if (p.pin && p.pin.name) {
        out += '  ' + plotVar + ' = ' + _pinReadFn(p.pin.type) + '(' + prefix + '_plot_' + n + '_pin);' + plotNote + '\n';
      } else {
        out += '  ' + plotVar + ' = ' + prefix + '_plot_' + n + '_varMin; //<<< replace this Min value with your actual data -- chart \'' + chartLabel + '\' plot \'' + plotLabel + '\'\n';
      }
    }
    out += '}\n\n';
    return out;
  }

  /// Non-virtual chart data-send method — calls the virtual readPlotData
  /// hook (own class, unqualified) then streams the CSV plot record.
  /// PUBLIC (unlike the hook) because a parent level's own tickCharts()
  /// calls a descendant sub-menu's own <prefix>_sendData directly.
  function _chartSendDataMethod(item, className, hookName, baseNames) {
    const prefix = _chartPrefix(item, baseNames);
    let out = 'void ' + className + '::' + prefix + '_sendData(pfodParser &parser) {\n';
    out += '  if (' + prefix + '_plotDataTimer.justFinished()) {\n';
    out += '    ' + prefix + '_plotDataTimer.repeat(); // restart plot data timer, without drift\n';
    out += '    ' + hookName + '(); // virtual hook -- assigns the 3 plot vars\n';
    out += '    // send plot data in CSV format\n';
    out += '    parser.print(millis() - plot_msOffset); // time in milliseconds\n';
    for (let n = 1; n <= 3; n++) {
      out += '    parser.print(\',\'); parser.print(((float)(' + prefix + '_plot_' + n + '_var-' +
             prefix + '_plot_' + n + '_varMin)) * ' + prefix + '_plot_' + n + '_scaling + ' +
             prefix + '_plot_' + n + '_varDisplayMin);\n';
    }
    out += '    parser.println(); // end of CSV data record\n';
    out += '  }\n';
    out += '}\n\n';
    return out;
  }

  // pfodAutoCmd variable name for a drawing item's tap-cmd — the menu
  // item's own row-touch identity, independent of which dwg happens to be
  // linked to it. Never the dwg class/instance name, which comes from the
  // LINKED DWG's own name instead (see _dwgClassName/_dwgVarName).
  //
  // Uses the same type+number base as every other item type (see
  // _collectBaseNames) -- NOT dwgArduinoExport.js's own
  // dwgMenuItemCmdVar()/"dwgMenuItem_..." rule, which is a separate,
  // unrelated naming scheme for that file's own single-dwg wrapper-menu
  // generator (its "Generate Code"/"Generate Serial" buttons on the dwg
  // designer screen), not touched by labelChanges.txt.
  function _dwgCmdVarName(item, baseNames) {
    return _itemBase(item, baseNames) + '_Cmd';
  }

  // The generated dwg class/instance name is based on the LINKED DWG's
  // OWN name (via DwgArduinoExport.identifier — dwgArduinoExport.js,
  // the same "Generate Code"/"Generate Serial" feature's own per-dwg
  // generator, reused directly here — see _generateDrawingFiles), NOT
  // the menu item's own autoCmd. The two must name it identically since
  // this reuses that generator's own output verbatim.
  function _dwgClassName(item) {
    return 'Dwg_' + DwgArduinoExport.identifier(item.dwgName);
  }

  // The ACCESSOR call, not the raw global: Dwg_<name>.h declares
  // get_dwg_<name>() and Dwg_<name>.cpp defines it weak, returning the
  // generated default instance.  Going through it means a user can subclass
  // the dwg, define the accessor in their own .cpp, and take over without
  // editing any generated file (their instance is then the one init()ed and
  // the one whose loadCmd the menu prints).  Emitted by
  // DwgArduinoExport.generateDwgHeader/generateDwgCpp, which this file reuses
  // verbatim, so the two must agree on the name.
  function _dwgVarName(item) {
    return 'get_dwg_' + DwgArduinoExport.identifier(item.dwgName) + '()';
  }

  // True when a Drawing item's own linked dwg actually resolves in
  // DwgLibrary right now. A menu-level Drawing item's dwgName is never
  // null/invalid by construction (see addMenuItem.js/selectDwgForItem.js's
  // own deferred-creation guarantee, and state.js's _parseItemTolerant,
  // which drops any item that somehow isn't) — but the dwg itself can
  // still have been unloaded/removed from the library AFTER being
  // linked, so this is checked fresh at generate-code time, not assumed.
  function _dwgIsLinked(item) {
    return !!DwgLibrary.get(item.dwgName);
  }

  function _allDrawings(items) {
    const drawings = [];
    for (const item of items) {
      if (item.type === 'drawing') drawings.push({ item, where: 'main Menu' });
      if (item.type !== 'submenu' || !item.subMenu) continue;
      for (const sItem of item.subMenu.items) {
        if (sItem.type === 'drawing') drawings.push({ item: sItem, where: 'sub-menu' });
        if (sItem.type !== 'submenu' || !sItem.subMenu) continue;
        for (const ssItem of sItem.subMenu.items) {
          if (ssItem.type === 'drawing') drawings.push({ item: ssItem, where: 'sub-sub-menu' });
        }
      }
    }
    return drawings;
  }

  // ── Sub-menu class naming ────────────────────────────────────────
  // Every 'submenu' item anywhere in the tree (main-level sub-menus and
  // their own nested sub-sub-menus) gets its own generated class. Names
  // are derived from the item's own stable base identifier (see
  // _collectBaseNames -- already globally deduped there, so no separate
  // dedup pass is needed here), assigned ONCE up front: both the outer
  // delegation code (main menu / a parent sub-menu calling into a child)
  // and the child's own generated file need to agree on the exact same
  // className/varName.

  function _assignSubMenuNames(items, baseNames, out) {
    for (const item of items) {
      if (item.type !== 'submenu' || !item.subMenu) continue;
      const ident = _itemBase(item, baseNames);
      out.set(item, { className: 'SubMenu_' + ident, varName: 'subMenu_' + ident });
      _assignSubMenuNames(item.subMenu.items, baseNames, out);
    }
  }

  /// @param {object} state
  /// @param {Map} baseNames  _collectBaseNames(state) result
  /// @returns {Map<object, {className: string, varName: string}>} every
  ///          submenu item anywhere in the tree -> its assigned class name
  function _collectSubMenuNames(state, baseNames) {
    const out = new Map();
    _assignSubMenuNames(state.rootMenu.items, baseNames, out);
    return out;
  }

  /// How generated code names the MAIN MENU object — the accessor call,
  /// never the raw `mainMenu` global.  pfodMainMenu.h declares
  /// get_pfodMainMenu() and pfodMainMenu.cpp defines it weak returning the
  /// default instance, so a user can subclass pfodMainMenu, define their
  /// own instance, and define get_pfodMainMenu() in their own .cpp to
  /// return it — the weak default is dropped at link time and no generated
  /// file needs editing.  Mirrors dwgArduinoExport.js's own _dwgAccessor().
  /// Every generated call has to go through this or the subclass is never
  /// the object init()/handle() actually run on.
  /// @returns {string}
  function _mainMenuAccessor() {
    return 'get_pfodMainMenu()';
  }

  /// The same accessor scheme for a sub-menu object: SubMenu_<ident>.h
  /// declares get_subMenu_<ident>(), its .cpp defines it weak returning the
  /// default instance.  A parent (the main menu, or an outer sub-menu)
  /// reaches its children only through this, so a subclassed sub-menu is
  /// the object that gets init()ed, sent, and handed commands.
  /// @param {{varName: string}} info — a _collectSubMenuNames() entry
  /// @returns {string}
  function _subMenuAccessor(info) {
    return 'get_' + info.varName + '()';
  }

  /// True if `menu` itself, or any descendant sub-menu at any depth,
  /// contains at least one chart item. tickCharts() only needs to exist
  /// (declared, defined, called, and delegated-to from a parent) at
  /// levels where this is true — everywhere else it would just be dead
  /// code: no chart of its own to send, and nothing below it to
  /// delegate to either.
  /// @param {object} menu
  /// @returns {boolean}
  function _subtreeHasChart(menu) {
    for (const item of menu.items) {
      if (item.type === 'chart') return true;
      if (item.type === 'submenu' && item.subMenu && _subtreeHasChart(item.subMenu)) return true;
    }
    return false;
  }

  /// True if `item` is an onoff with a pulse timer configured -- the items
  /// that need a <cmd>_pulseStartTime / _pulseRunning / _PULSE_LENGTH set
  /// of statics and a <cmd>_checkPulse() called on every loop.
  /// @param {object} item
  /// @returns {boolean}
  function _itemHasPulse(item) {
    return item.type === 'onoff' && item.pulse && item.pulse !== 'none';
  }

  /// True if `menu` itself, or any descendant sub-menu at any depth, has a
  /// pulsed onoff item. The sub-menu counterpart of _subtreeHasChart: a
  /// pulse timer has to be checked on every loop, but a sub-menu has no
  /// loop of its own, so tickPulses() cascades down from pfodMainMenu
  /// ::handle() exactly the way tickCharts() does -- and, like tickCharts,
  /// only exists at levels where this is true.
  /// @param {object} menu
  /// @returns {boolean}
  function _subtreeHasPulse(menu) {
    for (const item of menu.items) {
      if (_itemHasPulse(item)) return true;
      if (item.type === 'submenu' && item.subMenu && _subtreeHasPulse(item.subMenu)) return true;
    }
    return false;
  }

  /// True if any of `items` needs the swap01() helper -- an onoff whose pin
  /// inverts its output.  That is the exact condition guarding every call
  /// site: _itemDispatchBranch's own invertOutput branch (both menu levels)
  /// and sendMainMenu / sendMainMenuUpdate's own swapped current state.
  /// Declared and defined per-file only when one of those actually emits a
  /// call, since an unused `static` function draws a -Wunused-function
  /// warning.
  /// @param {Array} items
  /// @returns {boolean}
  function _needsSwap01(items) {
    return items.some(i => i.type === 'onoff' && i.pin && i.pin.invertOutput);
  }

  /// Collect every dwg reachable from the design's own Drawing menu
  /// items (main + sub + sub-sub menu, each expanded via
  /// DwgArduinoExport.collectAllDwgs (dwgArduinoExport.js) into whatever
  /// it reaches via insertDwg too) and generate its REAL Dwg_<name>.h/
  /// .cpp pair via DwgArduinoExport's own per-dwg generator — the exact
  /// same generator the Dwg Controls Panel's own Generate Code/Generate
  /// Serial button uses for a single dwg, reused here directly instead
  /// of a generic stub, per direction ("follow the create/edit dwg
  /// Generate Serial format for adding the dwg to the menu generated
  /// code"). A dwg linked from more than one Drawing item (or reached
  /// via more than one insertDwg chain) is only generated once —
  /// collectAllDwgs already dedupes via its own `collected` Set.
  /// Missing dwgs (linked but not currently loaded, or an insertDwg
  /// target reached from one that is) don't stop generation — the
  /// missing set is threaded into every generated .cpp so a reference
  /// to one is commented out there too (DwgArduinoExport.generateDwgCpp's
  /// own missingDwgSet param), matching the Dwg Controls Panel's own
  /// missing-dwg tolerance; the caller reports `missing` back to the user.
  /// @param {object} state
  /// @returns {{files: Array<{filename: string, content: string}>,
  ///            names: Array<string>, missing: Array<string>}} `names`
  ///          is every dwg actually generated (for the caller to also
  ///          bundle each one's own re-loadable .pfodDwg_json)
  function _generateDrawingFiles(state) {
    const drawings  = _allDrawings(state.rootMenu.items);
    const collected = new Set();
    const missing   = [];
    drawings.forEach(({ item }) => {
      DwgArduinoExport.collectAllDwgs(item.dwgName, collected, missing);
    });

    const missingSet = new Set(missing);
    const names = Array.from(collected);
    const files = [];
    names.forEach((dwgName) => {
      const dwg = DwgLibrary.get(dwgName);
      const flatDwg = Object.assign({}, dwg, { items: flattenTouchActions(dwg.items || []) });
      const cls = 'Dwg_' + DwgArduinoExport.identifier(dwgName);
      files.push({ filename: cls + '.h',   content: DwgArduinoExport.generateDwgHeader(flatDwg) });
      files.push({ filename: cls + '.cpp', content: DwgArduinoExport.generateDwgCpp(flatDwg, missingSet) });
    });
    return { files, names, missing };
  }

  function _pinModeStr(pinType) {
    if (pinType === 'digital_input') return 'INPUT';
    return 'OUTPUT';
  }

  function _pinWriteFn(pinType) {
    if (pinType === 'pwm_output') return 'analogWrite';
    if (pinType === 'dac_output')  return 'dacWrite';
    return 'digitalWrite';
  }

  /// Read-side counterpart to _pinWriteFn.  Unlike writes — where a pin
  /// that natively supports DAC output needs dacWrite() rather than
  /// analogWrite() — reads have no such split: analogRead()/digitalRead()
  /// are the Arduino core API on every board family this generator emits
  /// for (AVR, ESP32, ESP8266/ESP8285, RP2040/RP2350), so the function is
  /// chosen by what the pin is being used AS, not by the chip.  The one
  /// target with no Arduino pin API at all, "Minimal C Code", is emitted
  /// by generateCcode.js, which never generates pin reads or writes.
  /// analog_input_serial (ESP32 ADC2, usable only on a Serial connection)
  /// is still an ordinary analogRead() — the restriction is on WHEN the
  /// pin can be offered, handled in the pin pickers, not on how it reads.
  ///
  /// NOTE the ADC's own full-scale count is a chip property analogRead()
  /// does not normalise (AVR/RP2040 0-1023, ESP32 0-4095 by default) —
  /// that is carried by each plot's own Data Variable Range, set in the
  /// plot editor, not by this function.
  /// @param {string} pinType — a PinType value from the item/plot's pin
  /// @returns {string} Arduino read-function name
  function _pinReadFn(pinType) {
    if (pinType === 'analog_input' || pinType === 'analog_input_serial') return 'analogRead';
    return 'digitalRead';
  }

  // ── Format comment ───────────────────────────────────────────────
  // Maps pfod color codes to human-readable names for inline code
  // comments.

  const _COLOR_NAME = {
    r: 'red', g: 'green', b: 'blue', bl: 'dark blue', bk: 'black',
    w: 'white', s: 'silver', gy: 'grey', l: 'light blue', y: 'yellow',
    p: 'pink', o: 'orange', f: 'flesh',
  };

  function _colorName(code) {
    return _COLOR_NAME[code] || code;
  }

  function _fmtComment(eff) {
    const parts = [];
    if (eff.bgColour)     parts.push('background ' + _colorName(eff.bgColour));
    if (eff.flash)        parts.push('flash');
    if (eff.sound)        parts.push('sound');
    if (eff.fontSize > 0) parts.push('+' + eff.fontSize + ' size');
    if (eff.fontSize < 0) parts.push(eff.fontSize + ' size');
    if (eff.bold)         parts.push('bold');
    if (eff.italic)       parts.push('italic');
    if (eff.underline)    parts.push('underline');
    if (eff.fontColour)   parts.push(_colorName(eff.fontColour) + ' text');
    return parts.length > 0 ? ' // ' + parts.join(', ') : '';
  }

  // ── pfod message builder (for the .ino comment) ──────────────────
  // Constructs the full pfod menu message as pfodApp would receive it,
  // including refresh/version marker.

  function _pfodMsgForComment(state) {
    const menu = state.getActiveMenu();
    const fmt  = DesignerEditPrompt.buildPromptScreenFormat(menu.promptFormat);
    let out = '{,' + fmt + '~' + menu.promptText + '`0~V1';
    for (let i = 0; i < menu.items.length; i++) {
      const item    = menu.items[i];
      const wireCmd = 'c' + i;
      const eff     = _effectiveFmt(item.formats, menu.promptFormat);
      const slotFmt  = designerItemPrefix(eff);
      const inlineFmt = designerInlineFormat(eff);
      const disabledSlotFlag = (item.type !== 'label' && item.formats.disabled) ? '!' : '';

      if (item.type === 'onoff') {
        const fmtChar = item.displayFormat === 'text' ? 't' : item.displayFormat === 'slider' ? 's' : '';
        out += '|' + wireCmd + disabledSlotFlag + slotFmt +
               '`' + item.current +
               '~' + inlineFmt + (item.text || '') +
               '~' + (item.trailingText || '') +
               '~' + (item.lowText || 'Low') + '\\' + (item.highText || 'High') +
               '~' + fmtChar;
      } else if (item.type === 'onoffdisplay') {
        const fmtChar = item.displayFormat === 'text' ? 't' : item.displayFormat === 'slider' ? 's' : '';
        out += '|!' + wireCmd + slotFmt +
               '`' + item.current +
               '~' + inlineFmt + (item.text || '') +
               '~' + (item.trailingText || '') +
               '~' + (item.lowText || 'Off') + '\\' + (item.highText || 'On') +
               '~' + fmtChar;
      } else if (item.type === 'pwm') {
        const fmtChar = item.displayFormat === 'text' ? 't' : item.displayFormat === 'slider' ? 's' : '';
        out += '|' + wireCmd + disabledSlotFlag + slotFmt +
               '`' + item.currentValue +
               '~' + inlineFmt + (item.text || '') +
               '~' + (item.trailingText || '') +
               '`' + item.maxValue + '`' + item.minValue +
               '~' + (item.maxScaleStr || '') +
               '~' + (item.minScaleStr || '') +
               '~' + fmtChar;
      } else if (item.type === 'label') {
        out += '|!' + wireCmd + slotFmt + '~' + inlineFmt + (item.text || '');
      } else {
        // button (and any future types)
        out += '|' + wireCmd + disabledSlotFlag + slotFmt + '~' + inlineFmt + (item.text || '');
      }
    }
    out += '}';
    return out;
  }

  // ── .ino generator ───────────────────────────────────────────────

  function _generateIno(state) {
    let out = _fileHeader(state);

    // The rest of the sketch (connection setup/parser wiring/setup/loop)
    // comes from variants/<...>/<connection>.ino, built into INO_TEMPLATES
    // by build_boards.js (see designer/boards/shared/inoTemplates.js) —
    // this keeps the sketch body editable per board/connection without
    // touching this generator.  Used verbatim, no substitution.
    const connection = state.connection || 'serial';
    const connCfg     = state.board.connections[connection];
    const templateId  = connCfg && connCfg.inoTemplateId;
    const template     = templateId && INO_TEMPLATES[templateId];
    if (!template) {
      throw new Error('[DesignerGenerateCode] no "' + connection + '" .ino template found for board "' + state.board.name + '"');
    }
    out += template;
    return out;
  }

  // ── Non-Arduino CPP adapter header ───────────────────────────────
  // "Non-Arduino CPP code" target (family 'nonArduinoCpp') reuses this
  // generator's normal _generateH/_generateCpp/_generateSubMenuFiles
  // output almost completely unmodified -- still `#include <pfodParser.h>`
  // and still wraps literals in Arduino's F("...") PROGMEM macro, exactly
  // as for every other (Arduino) family. The generated code always uses
  // the pfodStream/pfodPrint names (see _generateH's pfodCloseConnectionPtr
  // typedef and _generateCpp's debugPtr), never the Arduino Stream/Print
  // names, so the same generated code is byte-identical between Arduino
  // and non-Arduino boards -- the Arduino pfodParser library provides
  // `typedef Print pfodPrint;` / `typedef Stream pfodStream;` so it still
  // compiles there, while pfodParserCPP has pfodStream/pfodPrint as its
  // real (non-aliased) class names. _triggerDownload adds extra generated
  // files alongside the others for 'nonArduinoCpp' only: a local
  // pfodParser.h that pulls in the real (non-Arduino) pfodParserCPP.h and
  // defines F(x) as a no-op -- so the rest of the unchanged generated code
  // compiles as-is -- plus the static target_Stream.h/.cpp (a pfodStream
  // skeleton the user completes for their board's UART, used by
  // variants/nonArduinoCpp/serial.tpl) and target_pfodClock.cpp (supplies
  // the micros() pfodParserCPP needs) from NON_ARDUINO_CPP_FILES (built by
  // build_boards.js from variants/nonArduinoCpp/, see inoTemplates.js's
  // sibling registry), and readme.txt explaining both.
  function _nonArduinoCppAdapterHeader(state) {
    return _fileHeader(state) +
      '// Adapter so the generated pfodMainMenu.h/.cpp\'s #include <pfodParser.h>,\n' +
      '// F("...") and millis() calls work unchanged against the plain-C++ pfodParserCPP\n' +
      '// library. Keep this file alongside the other generated files (same\n' +
      '// folder) so <pfodParser.h> resolves to it.\n' +
      '#pragma once\n' +
      '#include "pfodParserCPP.h"\n' +
      '#include "pfodClock.h" // millis(), derived from micros() -- see readme.txt if micros() does not work on your micro\n' +
      '#ifndef F\n' +
      '#define F(string_literal) (string_literal)\n' +
      '#endif\n';
  }

  // ── .h generator ──────────────────────────────────────────────────
  // pfodMainMenu is a real class (public virtual sendMainMenu/
  // sendMainMenuUpdate — public so a sketch can send the menu itself, and
  // matching SubMenu_<ident>'s own public sendMenu/sendMenuUpdate —
  // and per-item action hooks — the method SHAPE of generated-code-
  // structure.md's pfodMainMenu_Base) but with no thin/Base split: hook
  // bodies live directly in this one class (see _generateCpp), matching
  // dwgArduinoExport.js's own flat, unsplit Dwg_<name> class style. The
  // free-function bridge (handle_mainMenuFnPtr / init_pfodMainMenu /
  // handle_pfodMainMenu) is what the .ino templates call, not the class
  // directly. init_pfodMainMenu has two overloads: the Serial/BLE
  // templates pass their own parser, HTTP/TCP pass none.

  function _generateH(state) {
    const menu  = state.getActiveMenu();
    const items = menu.items;
    const baseNames = _collectBaseNames(state);
    const hookNames = _computeHookNames(items, baseNames);

    let out = _fileHeader(state);
    out += '#ifndef PFOD_MAIN_MENU_H\n';
    out += '#define PFOD_MAIN_MENU_H\n';
    out += '// pfodMainMenu.h\n';
    out += '\n';
    out += '#include <pfodParser.h>\n';
    out += 'typedef void (*pfodCloseConnectionPtr)(pfodStream *);  // the pointer to the method that handles parser closeConnection calls\n';
    out += '\n';
    const charts = items.filter(i => i.type === 'chart');

    out += 'class pfodMainMenu {\n';
    out += '  public:\n';
    out += '    pfodMainMenu();\n';
    // virtual: init()/handle() are reached through a pfodMainMenu& returned
    // by get_pfodMainMenu(), so a subclass's own versions only run if these
    // dispatch. Non-virtual would silently run the base version instead.
    // tickCharts()/<chart>_sendData() are called from handle(), i.e. also on
    // whatever object the accessor supplied, and are virtual for the same
    // reason -- a subclass overriding one has to be the one that runs.
    // init(primingParser) primes this menu and every drawing/sub-menu it
    // reaches by sending each once to primingParser, muted with
    // setStream(NULL) for the duration and then restored. A reference, not
    // a pointer: init_pfodMainMenu() always supplies a parser, so there is
    // no "not primed" path. No init() ever creates a pfodParser of its own.
    out += '    // init() primes this menu and its drawings/sub-menus by sending each once to\n';
    out += '    // primingParser, muted with setStream(NULL) for the duration and then restored.\n';
    out += '    // Subclasses overriding init() must use this same signature (mark it override),\n';
    out += '    // add  using pfodMainMenu::init;  and chain with pfodMainMenu::init(primingParser).\n';
    out += '    virtual void init(pfodParser& primingParser);\n';
    out += '    virtual void init(pfodCloseConnectionPtr _closeConnectionFnPtr, pfodParser& primingParser);\n';
    out += '    virtual void sendMainMenu(pfodParser &parser);\n';
    out += '    virtual void sendMainMenuUpdate(pfodParser &parser);\n';
    out += '    virtual void handle(pfodParser &parser);\n';
    if (_subtreeHasChart(menu)) {
      out += '    virtual void tickCharts(pfodParser &parser); // streams this level\'s own charts + every nested sub-menu\'s\n';
    }
    for (const item of charts) {
      out += '    virtual void ' + _chartPrefix(item, baseNames) + '_sendData(pfodParser &parser); // chart -- \'' + _labelComment(item) + '\'\n';
    }
    out += '  protected:\n';
    out += _declareHookLines(items, hookNames);
    // pfodAutoCmd members — one per item (main menu's own items only —
    // a sub-menu's own items are declared as members of its own
    // SubMenu_<ident> class instead, see _generateSubMenuFiles).
    // protected, not private, so a user's own subclass can reach the cmd
    // of any item it wants to handle itself.
    for (const item of items) {
      const label = _labelComment(item);
      if (item.type === 'drawing') {
        out += '    pfodAutoCmd ' + _dwgCmdVarName(item, baseNames) + '; // drawing -- \'' + label + '\'\n';
      } else {
        out += '    pfodAutoCmd ' + _cmdVarName(item, baseNames) + '; // ' + item.type + ' -- \'' + label + '\'\n';
      }
    }
    out += '  private:\n';
    out += '    bool initialized;\n';
    out += '    pfodCloseConnectionPtr closeConnectionFnPtr;\n';
    out += '};\n';
    out += '\n';
    out += '// entry points used by the main sketch\n';
    out += 'typedef  void (*handle_mainMenuFnPtr)(pfodParser & parser);\n';
    out += '// Serial/BLE sketches pass their own parser to prime the init tree;\n';
    out += '// HTTP/TCP sketches have none at init time, so a temporary priming parser is created.\n';
    out += 'handle_mainMenuFnPtr init_pfodMainMenu(pfodCloseConnectionPtr = NULL);\n';
    out += 'handle_mainMenuFnPtr init_pfodMainMenu(pfodCloseConnectionPtr _closeConnectionFnPtr, pfodParser& primingParser);\n';
    out += 'void handle_pfodMainMenu(pfodParser & parser);\n';
    out += '\n';
    // The accessor, not the raw global, is what init_pfodMainMenu() and
    // handle_pfodMainMenu() call -- so defining it in your own .cpp swaps in
    // your subclass without editing a single generated file.
    out += '// The main menu object the sketch runs.  To add your own behaviour,\n';
    out += '// subclass pfodMainMenu, define your own instance, and define this\n';
    out += '// function in YOUR .cpp to return it -- the weak default in\n';
    out += '// pfodMainMenu.cpp is then replaced at link time and NONE of these\n';
    out += '// generated files need editing:\n';
    out += '//     MyMainMenu myMainMenu;\n';
    out += '//     pfodMainMenu& get_pfodMainMenu() { return myMainMenu; }\n';
    out += '// The unused default instance then never has init() called on it.\n';
    out += 'pfodMainMenu& get_pfodMainMenu();\n';
    // The instance is a real (non-static) global defined in pfodMainMenu.cpp,
    // declared here so the sketch -- or any other translation unit -- can
    // reach it directly, e.g. to call sendMainMenu/sendMainMenuUpdate.
    out += 'extern pfodMainMenu mainMenu; // the default instance\n';
    out += '#endif\n';
    return out;
  }

  // ── .cpp generator ───────────────────────────────────────────────

  function _generateCpp(state) {
    const name  = state.name;
    const menu  = state.getActiveMenu();
    const items = menu.items;
    const charts    = items.filter(i => i.type === 'chart');
    const drawings  = items.filter(i => i.type === 'drawing');
    const childSubs = items.filter(i => i.type === 'submenu' && i.subMenu);
    const baseNames = _collectBaseNames(state);
    const submenuNames = _collectSubMenuNames(state, baseNames);
    const hookNames = _computeHookNames(items, baseNames);

    let out = _fileHeader(state);
    out += '/* ===== pfod Command for ' + name + ' ====\n';
    out += 'pfodApp msg {.} --> ' + _pfodMsgForComment(state) + '\n';
    out += ' */\n';
    out += '// pfodMainMenu.cpp\n';
    out += '\n';
    out += '#include "pfodMainMenu.h"\n';
    out += '#include <pfodParser.h>\n';
    out += '#include <pfodDebugPtr.h>\n';
    // No <pfodDwgs.h> / <pfodDrawing.h> here -- each Dwg_<name>.h below
    // already pulls in what a drawing needs, matching dwgArduinoExport.js's
    // own _generateMainMenuCpp (the reference single-dwg pfodMainMenu.cpp).
    if (drawings.length > 0) {
      for (const item of drawings) {
        if (_dwgIsLinked(item)) {
          out += '#include "' + _dwgClassName(item) + '.h"\n';
        } else {
          out += '// MISSING: dwg \'' + item.dwgName + '\' is not currently loaded --\n' +
                 '// load it and regenerate to include this line:\n' +
                 '// #include "' + _dwgClassName(item) + '.h"\n';
        }
      }
    }
    for (const child of childSubs) {
      const childPrompt = _cppStr((child.subMenu.promptText || '').replace(/\n/g, ' ').trim() || (child.text || '').replace(/\n/g, ' ').trim());
      out += '#include "' + submenuNames.get(child).className + '.h" // sub-menu -- \'' + childPrompt + '\'\n';
    }
    out += '\n';
    out += '// #define DEBUG\n';
    out += '\n';
    // The one real instance, non-static and declared `extern` in the .h so
    // the sketch can reach it directly.  Defined up here, above everything
    // that might want it, rather than buried after the file's statics.
    out += 'pfodMainMenu mainMenu;\n';
    out += '// weak: defining this function in any other .cpp replaces it, which is\n';
    out += '// how a subclass takes over without editing this file -- see pfodMainMenu.h\n';
    out += 'pfodMainMenu& __attribute__((weak)) get_pfodMainMenu() { return mainMenu; }\n';
    out += '\n';
    // Pin constants for this menu's own pinned items, and for any chart plot
    // wired to an analog input.  Collected first so the '// Pin settings'
    // header is only emitted when something actually lands under it -- a
    // menu with no hardware would otherwise get a dangling header.
    const pinLines = [];
    for (const item of items) {
      if (item.pin && item.pin.name) {
        const pinLabel = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || item.type);
        pinLines.push('const int ' + _pinConstName(item, baseNames) + ' = ' + item.pin.codeName + '; // name the ' + item.pin.type.replace(/_/g, ' ') + ' pin for \'' + pinLabel + '\'\n');
      }
    }
    for (const item of charts) {
      const prefix = _chartPrefix(item, baseNames);
      for (let n = 1; n <= 3; n++) {
        const p = item.plots[n - 1];
        if (p.pin && p.pin.name) {
          const plotLabel = _cppStr((p.plotLabel || '').replace(/\n/g, ' ').trim() || ('plot ' + n));
          pinLines.push('const int ' + prefix + '_plot_' + n + '_pin = ' + p.pin.codeName + '; // name the analog input pin for \'' + plotLabel + '\'\n');
        }
      }
    }
    // A board with no pin definitions at all still gets the header plus its
    // "fill these in yourself" note -- that note IS the content in that case.
    const noBoardPins = state.board.pins.length === 0;
    if (pinLines.length > 0 || noBoardPins) {
      out += '// Pin settings\n';
      if (noBoardPins) {
        out += '// Fill in the appropriate pin nos for your board here\n';
      }
      pinLines.forEach((line) => { out += line; });
      out += '\n';
    }
    out += 'static pfodPrint* debugPtr = NULL;  // local to this file\n';
    out += 'static const unsigned long refresh_ms = ' + menu.refresh_ms + '; // main menu refresh\n';
    out += 'const char* mainMenuPromptText_var = "' + _cppStr(menu.promptText || '') + '"; // current prompt text -- change this + call sendMainMenu() or sendMainMenuUpdate() to update the prompt\n';
    if (_needsSwap01(items)) {
      out += 'static int swap01(int in);\n';
    }
    if (charts.length > 0) {
      out += 'float getPlotVarScaling(long varMax, long varMin, float displayMax, float displayMin);\n';
    }
    out += '\n';

    // Variable declarations for stateful items (onoff / pwm / label / button /
    // sub-menu text).
    for (const item of items) {
      if (item.type === 'label') {
        const textVar = _intVarName(item, baseNames);
        const leading = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || 'Label');
        out += 'const char* ' + textVar + ' = "' + _cppStr(item.text || '') + '"; // current text for \'' + leading + '\' -- change this + call sendMainMenu() to update the label (see docs/pfodAI-guide.md §6.3a to also push it via sendMainMenuUpdate())\n';
      } else if (item.type === 'button') {
        const textVar = _intVarName(item, baseNames);
        const leading = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || 'Button');
        out += 'const char* ' + textVar + ' = "' + _cppStr(item.text || '') + '"; // current text for \'' + leading + '\' -- change this + call sendMainMenu() to update the button\n';
      } else if (item.type === 'submenu') {
        const textVar = _intVarName(item, baseNames);
        const leading = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || 'Sub-menu');
        out += 'const char* ' + textVar + ' = "' + _cppStr(item.text || '') + '"; // current text for \'' + leading + '\' -- change this + call sendMainMenu() to update the sub-menu button\n';
      } else if (item.type === 'onoff') {
        const intVar  = _intVarName(item, baseNames);
        const leading = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || 'output');
        const initVar = (item.pin && item.pin.invertOutput) ? (item.current === 0 ? 1 : 0) : item.current;
        out += 'int ' + intVar + ' = ' + initVar + '; // name the variable for \'' + leading + '\'  0=' + _commentText(item.lowText || 'Low') + ' 1=' + _commentText(item.highText || 'High') + ' \n';
        if (item.pulse && item.pulse !== 'none') {
          const cmdVar   = _cmdVarName(item, baseNames);
          const pulseSecs = (item.pulse_ms / 1000.0).toFixed(1);
          out += 'static unsigned long ' + cmdVar + '_pulseStartTime=0; // the time when ' + cmdVar + ' pulse started -- \'' + leading + '\'\n';
          out += 'static bool ' + cmdVar + '_pulseRunning = false; // true when ' + cmdVar + ' pulse running -- \'' + leading + '\'\n';
          out += 'static unsigned long ' + cmdVar + '_PULSE_LENGTH = ' + item.pulse_ms + '; // ' + pulseSecs + ' secs -- \'' + leading + '\'\n';
          out += 'static void ' + cmdVar + '_checkPulse(); // \'' + leading + '\'\n';
        }
      } else if (item.type === 'pwm') {
        const intVar  = _intVarName(item, baseNames);
        const leading = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || 'slider');
        out += 'int ' + intVar + ' = ' + item.minValue + '; // initial value for \'' + leading + '\' range ' + item.minValue + ' to ' + item.maxValue + '\n';
      } else if (item.type === 'onoffdisplay') {
        const intVar  = _intVarName(item, baseNames);
        const leading = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || 'display');
        out += 'int ' + intVar + ' = ' + item.current + '; // display variable for \'' + leading + '\'  0=' + _commentText(item.lowText || 'Off') + ' 1=' + _commentText(item.highText || 'On') + ' \n';
      } else if (item.type === 'datadisplay') {
        const intVar  = _intVarName(item, baseNames);
        const leading = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || 'reading');
        out += 'int ' + intVar + ' = ' + item.minValue + '; // data display variable for \'' + leading + '\' range ' + item.minValue + ' to ' + item.maxValue + '\n';
        if (item.pin && item.pin.name) {
          out += 'pfodDelay ' + _itemBase(item, baseNames) + '_adcTimer; // ADC timer for \'' + leading + '\'\n';
          out += 'unsigned long ' + _itemBase(item, baseNames) + '_ADC_READ_INTERVAL = 1000; // 1sec, edit this to change adc read interval -- \'' + leading + '\'\n';
          out += 'void ' + _itemBase(item, baseNames) + '_readADC(); // for \'' + leading + '\'\n';
        }
      }
    }
    out += '\n';

    // Each linked dwg's own global instance (Dwg_X dwg_X;) is defined
    // exactly once, in that dwg's own Dwg_X.cpp (DwgArduinoExport's own
    // generateDwgCpp) — its Dwg_X.h (already #included above) declares
    // it `extern`, which is all this file needs to use it. Declaring a
    // SECOND real (non-extern) instance here would be a duplicate
    // definition and fail to link.
    // Not static -- a sub-menu's own SubMenu_<ident>.cpp (a different
    // translation unit) also reads these for its own charts, see
    // _generateSubMenuFiles's own 'extern' declarations.
    out += 'unsigned long plot_msOffset = 0; // set by {@} response\n';
    out += 'bool clearPlot = false; // set by the {@} response code\n';
    out += '\n';
    for (const item of charts) {
      const prefix = _chartPrefix(item, baseNames);
      const chartLabel = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || 'chart');
      out += '// plotting data variables for \'' + chartLabel + '\'\n';
      for (let n = 1; n <= 3; n++) {
        const p = item.plots[n - 1];
        const plotLabel = _cppStr((p.plotLabel || '').replace(/\n/g, ' ').trim() || ('plot ' + n));
        const plotNote = ' // chart \'' + chartLabel + '\' -- plot \'' + plotLabel + '\'\n';
        out += 'static int ' + prefix + '_plot_' + n + '_varMin = ' + p.dataRangeMin + ';' + plotNote;
        out += 'static int ' + prefix + '_plot_' + n + '_var = ' + prefix + '_plot_' + n + '_varMin;' + plotNote;
        out += 'static float ' + prefix + '_plot_' + n + '_scaling;' + plotNote;
        out += 'static float ' + prefix + '_plot_' + n + '_varDisplayMin = ' + _floatLit(p.displayMin) + ';' + plotNote;
      }
      const intervalIdx   = chartDataIntervalIdx(item);
      const intervalMs    = CHART_DATA_INTERVALS[intervalIdx];
      const intervalLabel = CHART_DATA_INTERVAL_LABELS[intervalIdx];
      out += 'static pfodDelay ' + prefix + '_plotDataTimer; // plot data timer -- \'' + chartLabel + '\'\n';
      out += 'static unsigned long ' + prefix + '_PLOT_DATA_INTERVAL = ' + intervalMs + ';// ms == ' + intervalLabel + ', edit this to change the plot data interval -- \'' + chartLabel + '\'\n';
    }
    if (charts.length > 0) out += '\n';

    // Per-item action hook bodies -- see _computeHookNames/_declareHookLines
    // in this file's shared helpers section; bodies hold exactly what used
    // to be inlined directly in the mechanical dispatch branch below.
    // Emitted as the FIRST methods in the file: these are what the user
    // edits, so they go above the fully-generated machinery (constructor /
    // init / handle / tickCharts / sendMainMenu*) rather than being buried
    // after it.  Everything they reference -- pin constants, plot-data
    // statics, and the getPlotVarScaling / <cmd>_readADC forward
    // declarations -- is emitted above this point.
    for (const item of items) {
      const hookName = hookNames.get(item);
      if (!hookName) continue;
      if      (item.type === 'onoff')  out += _onoffHookBody(item, 'pfodMainMenu', hookName, baseNames);
      else if (item.type === 'pwm')    out += _pwmHookBody(item, 'pfodMainMenu', hookName, baseNames);
      else if (item.type === 'button') out += _buttonHookBody(item, 'pfodMainMenu', hookName);
      else if (item.type === 'chart')  out += _chartReadPlotDataHookBody(item, 'pfodMainMenu', hookName, baseNames);
    }

    out += 'pfodMainMenu::pfodMainMenu() {\n';
    out += '  initialized = false;\n';
    out += '  closeConnectionFnPtr = NULL;\n';
    out += '}\n\n';

    out += '// Sets the close-connection callback, then calls the (virtual) one-arg init(),\n';
    out += '// so a subclass overrides just the one-arg version.\n';
    out += 'void pfodMainMenu::init(pfodCloseConnectionPtr _closeConnectionFnPtr, pfodParser& primingParser) {\n';
    out += '  if (!initialized) {\n';
    out += '    closeConnectionFnPtr = _closeConnectionFnPtr;\n';
    out += '  }\n';
    out += '  init(primingParser);\n';
    out += '}\n\n';
    out += 'void pfodMainMenu::init(pfodParser& primingParser) {\n';
    out += '  if (initialized) {\n';
    out += '    return;\n';
    out += '  }\n';
    out += '  (void)debugPtr;  // suppress not used warning\n';
    out += '#ifdef DEBUG\n';
    out += '  debugPtr = getDebugPtr();\n';
    out += '#endif\n';
    out += '  initialized = true;\n';
    for (const item of items) {
      const label = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || item.type);
      if (item.type === 'onoff') {
        const intVar  = _intVarName(item, baseNames);
        const initVar = (item.pin && item.pin.invertOutput) ? (item.current === 0 ? 1 : 0) : item.current;
        if (item.pin && item.pin.name) {
          const pinConst  = _pinConstName(item, baseNames);
          const initLevel = initVar ? 'HIGH' : 'LOW';
          out += '  pinMode(' + pinConst + ', ' + _pinModeStr(item.pin.type) + '); // ' + item.pin.type.replace(/_/g, ' ') + ' for \'' + label + '\' is initially ' + initLevel + ',\n';
          out += '  ' + _pinWriteFn(item.pin.type) + '(' + pinConst + ',' + intVar + '); // set output\n';
        }
      } else if (item.type === 'pwm') {
        const intVar = _intVarName(item, baseNames);
        if (item.pin && item.pin.name) {
          const pinConst = _pinConstName(item, baseNames);
          out += '  pinMode(' + pinConst + ', OUTPUT); // output for \'' + label + '\' is initially ' + item.minValue + ',\n';
          out += '  ' + _pinWriteFn(item.pin.type) + '(' + pinConst + ',' + intVar + '); // set output\n';
        }
      } else if (item.type === 'onoffdisplay') {
        if (item.pin && item.pin.name) {
          const pinConst = _pinConstName(item, baseNames);
          out += '  pinMode(' + pinConst + ', INPUT); // input for \'' + label + '\'\n';
        }
      } else if (item.type === 'datadisplay') {
        if (item.pin && item.pin.name) {
          out += '  ' + _itemBase(item, baseNames) + '_adcTimer.start(' + _itemBase(item, baseNames) + '_ADC_READ_INTERVAL); // start ADC timer -- \'' + label + '\'\n';
        }
      }
    }
    for (const item of charts) {
      const prefix = _chartPrefix(item, baseNames);
      const chartLabel = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || 'chart');
      out += '\n';
      out += '  // calculate the plot vars scaling here once to reduce computation\n';
      for (let n = 1; n <= 3; n++) {
        const p = item.plots[n - 1];
        const plotLabel = _cppStr((p.plotLabel || '').replace(/\n/g, ' ').trim() || ('plot ' + n));
        out += '  ' + prefix + '_plot_' + n + '_scaling = getPlotVarScaling(' + p.dataRangeMax + ',' +
               prefix + '_plot_' + n + '_varMin,' + _floatLit(p.displayMax) + ',' +
               prefix + '_plot_' + n + '_varDisplayMin); // chart \'' + chartLabel + '\' -- plot \'' + plotLabel + '\'\n';
      }
      out += '\n';
      out += '  ' + prefix + '_plotDataTimer.start(' + prefix + '_PLOT_DATA_INTERVAL); // start plot timer -- \'' + chartLabel + '\'\n';
    }
    // Prime the menu by sending it once at boot through the ONE priming
    // parser passed down the whole init tree (no init() creates its own
    // pfodParser -- a 296-byte stack frame each on AVR, nested parent ->
    // child, which exhausted an UNO's RAM). The parser is muted with
    // setStream(NULL) while priming, so passing a connected parser never
    // sends priming output to the client, then its stream is restored.
    //
    // BEFORE the drawings and sub-menus below, so the numbering follows the
    // nesting: this menu's own items take the lower values, and everything
    // it reaches takes higher ones.
    out += '  // Primes this menu by sending it once to primingParser, muted with\n' +
           '  // setStream(NULL) so nothing reaches a client, then the stream is restored.\n' +
           '  // Runs BEFORE the drawings and sub-menus below, which are passed the same parser.\n' +
           '  pfodStream* savedStream = primingParser.getPfodAppStream();\n' +
           '  primingParser.setStream(NULL);  // priming output is discarded\n' +
           '  sendMainMenu(primingParser);  // before any included dwgs or submenus to match later gets higher idx\n' +
           '  primingParser.setStream(savedStream);\n\n';
    for (const item of drawings) {
      const label = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || 'drawing');
      if (_dwgIsLinked(item)) {
        out += '  ' + _dwgVarName(item) + '.init(primingParser); // initialize drawing -- \'' + label + '\'\n';
      } else {
        out += '  // MISSING: dwg \'' + item.dwgName + '\' is not currently loaded -- load it and regenerate:\n' +
               '  // ' + _dwgVarName(item) + '.init(primingParser); // initialize drawing -- \'' + label + '\'\n';
      }
    }
    for (const child of childSubs) {
      const childPrompt = _cppStr((child.subMenu.promptText || '').replace(/\n/g, ' ').trim() || (child.text || '').replace(/\n/g, ' ').trim());
      out += '  ' + _subMenuAccessor(submenuNames.get(child)) + '.init(primingParser); // initialize sub-menu -- \'' + childPrompt + '\'\n';
    }
    out += '}\n\n';

    // handle() -- mechanical dispatch, unchanged shape from before the
    // class split; sub-menu items now delegate to their own instance
    // instead of inlining the sub-menu's own logic here.
    out += '// the loop routine runs over and over again forever:\n';
    out += 'void pfodMainMenu::handle(pfodParser& parser) {\n';
    out += '  if (!initialized) {\n';
    out += '    if (debugPtr) {\n';
    out += '      debugPtr->println(F(" Need to call init_pfodMainMenu() from setup()."));\n';
    out += '    }\n';
    out += '  }\n';
    out += '  uint8_t cmd = parser.parse(); // parse incoming data from connection\n';
    out += '  // parser returns non-zero when a pfod command is fully parsed\n';
    out += '  if (cmd != 0) { // have parsed a complete msg { to }\n';
    out += '    uint8_t* pfodFirstArg = parser.getFirstArg(); // may point to \\0 if no arguments in this msg.\n';
    out += '    pfod_MAYBE_UNUSED(pfodFirstArg); // may not be used, just suppress warning\n';
    out += '    long pfodLongRtn; // used for parsing long return arguments, if any\n';
    out += '    pfod_MAYBE_UNUSED(pfodLongRtn); // may not be used, just suppress warning\n';
    out += '    if (\'.\' == cmd) {\n';
    out += '      // pfodApp has connected and sent {.} , it is asking for the main menu\n';
    out += '      if (!parser.isRefresh()) {\n';
    out += '        sendMainMenu(parser); // send back the menu designed -- \'' + _cppStr((menu.promptText || '').replace(/\n/g, ' ').trim() || name) + '\'\n';
    out += '      } else {\n';
    out += '        sendMainMenuUpdate(parser); // menu is cached just send update -- \'' + _cppStr((menu.promptText || '').replace(/\n/g, ' ').trim() || name) + '\'\n';
    out += '      }\n';
    out += '\n';
    out += '      // handle {@} request\n';
    out += '    } else if(\'@\'==cmd) { // pfodApp requested \'current\' time\n';
    out += '      plot_msOffset = millis(); // capture current millis as offset rawdata timestamps\n';
    out += '      clearPlot = true; // clear plot on reconnect as have new plot_msOffset\n';
    out += '      parser.print(F("{@`0}")); // return `0 as \'current\' raw data milliseconds\n';
    out += '    \n';
    out += '\n';
    out += '    // now handle commands returned from button/sliders\n';

    const ctx = {
      longRtnAddr:    '&pfodLongRtn',
      longRtnDeref:   'pfodLongRtn',
      sendUpdateCall: 'sendMainMenuUpdate(parser)',
      returnTrue:     '',
      hookNames:      hookNames,
      chartContext:   '// in the main Menu of ' + name,
      baseNames:      baseNames,
    };
    for (const item of items) {
      out += _itemDispatchBranch(item, ctx, submenuNames);
    }
    for (const child of childSubs) {
      const info = submenuNames.get(child);
      const childPrompt = _cppStr((child.subMenu.promptText || '').replace(/\n/g, ' ').trim() || (child.text || '').replace(/\n/g, ' ').trim());
      out += '    } else if (' + _subMenuAccessor(info) + '.handleCmd(parser, cmd, pfodFirstArg, &pfodLongRtn)) {\n';
      out += '      // handled by the sub-menu\'s own items -- \'' + childPrompt + '\'\n';
    }

    out += '    } else if (\'!\' == cmd) {\n';
    out += '      // CloseConnection command\n';
    out += '      if (closeConnectionFnPtr) {\n';
    out += '        closeConnectionFnPtr(parser.getPfodAppStream());\n';
    out += '      }\n';
    out += '    } else {\n';
    out += '      // unknown command\n';
    out += '      parser.print(F("{}")); // always send back a pfod msg otherwise pfodApp will disconnect.\n';
    out += '    }\n';
    out += '  }\n';
    for (const item of items) {
      if (_itemHasPulse(item)) {
        const label = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || item.type);
        out += '  ' + _cmdVarName(item, baseNames) + '_checkPulse(); // \'' + label + '\'\n';
      }
    }
    // A sub-menu has no loop of its own, so its pulse timers are checked
    // from here, cascading down through tickPulses the same way tickCharts
    // does (see _subtreeHasPulse / _generateSubMenuFiles's own tickPulses).
    for (const child of childSubs) {
      if (!_subtreeHasPulse(child.subMenu)) continue; // that child has no tickPulses() of its own
      const childPrompt = _cppStr((child.subMenu.promptText || '').replace(/\n/g, ' ').trim() || (child.text || '').replace(/\n/g, ' ').trim());
      out += '  ' + _subMenuAccessor(submenuNames.get(child)) + '.tickPulses(); // sub-menu pulse timers -- \'' + childPrompt + '\'\n';
    }
    for (const item of items) {
      if (item.type === 'onoffdisplay' && item.pin && item.pin.name) {
        const intVar   = _intVarName(item, baseNames);
        const pinConst = _pinConstName(item, baseNames);
        const label = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || item.type);
        out += '  ' + intVar + ' = digitalRead(' + pinConst + '); // read input pin -- \'' + label + '\'\n';
      }
    }
    for (const item of items) {
      if (item.type === 'datadisplay' && item.pin && item.pin.name) {
        const label = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || item.type);
        out += '  ' + _itemBase(item, baseNames) + '_readADC(); // \'' + label + '\'\n';
      }
    }
    const hasCharts = _subtreeHasChart(menu);
    if (hasCharts) {
      out += '  tickCharts(parser); // stream every chart\'s data (this level + every nested sub-menu)\n';
    }
    out += '  //  <<<<<<<<<<<  Your other loop() code goes here \n';
    out += '  \n';
    out += '}\n';
    out += '\n';

    if (hasCharts) {
      out += 'void pfodMainMenu::tickCharts(pfodParser &parser) {\n';
      for (const item of charts) {
        out += '  ' + _chartPrefix(item, baseNames) + '_sendData(parser);\n';
      }
      for (const child of childSubs) {
        if (!_subtreeHasChart(child.subMenu)) continue; // that child has no tickCharts() of its own
        const childPrompt = _cppStr((child.subMenu.promptText || '').replace(/\n/g, ' ').trim() || (child.text || '').replace(/\n/g, ' ').trim());
        out += '  ' + _subMenuAccessor(submenuNames.get(child)) + '.tickCharts(parser); // sub-menu -- \'' + childPrompt + '\'\n';
      }
      out += '}\n\n';
    }

    // Per-chart sendData methods -- read plot inputs on the plot data
    // timer, call the virtual readPlotData hook, stream one CSV record
    // (time, plot1..plot3) per interval.
    for (const item of charts) {
      out += _chartSendDataMethod(item, 'pfodMainMenu', hookNames.get(item), baseNames);
    }
    if (charts.length > 0) {
      out += 'float getPlotVarScaling(long varMax, long varMin, float displayMax, float displayMin) {\n';
      out += '  long varRange = varMax - varMin;\n';
      out += '  if (varRange == 0) { varRange = 1; } // prevent divide by zero\n';
      out += '  return (displayMax - displayMin)/((float)varRange);\n';
      out += '}\n';
      out += '\n';
    }

    // sendMainMenu
    const promptFmtStr = DesignerEditPrompt.buildPromptScreenFormat(menu.promptFormat);

    out += 'void pfodMainMenu::sendMainMenu(pfodParser& parser) {\n';
    out += '  // !! Remember to change the parser version string OR Clear the cache\n';
    out += '  //    every time you edit this method\n';
    out += '  parser.menu();  // start a Menu screen pfod message.  Send {,\n';
    out += '  // send menu background, format, prompt, refresh and version\n';
    out += '  parser.print(F("' + _cppStr(promptFmtStr) + '~"));' + _fmtComment(menu.promptFormat) + '\n';
    out += '  parser.print(mainMenuPromptText_var); // output the current prompt text\n';
    out += '  parser.sendRefreshAndVersion(refresh_ms); // send the menu version \n';
    out += '  // send menu items\n';

    for (const item of items) {
      const eff      = _effectiveFmt(item.formats, menu.promptFormat);
      const slotFmt  = designerItemPrefix(eff);
      const inlineFmt = designerInlineFormat(eff);
      const fmtCmt   = _fmtComment(eff);

      const allFmt = slotFmt + inlineFmt;
      if (item.type === 'onoff') {
        const intVar      = _intVarName(item, baseNames);
        const disabledFlag = item.formats.disabled ? '!' : '';
        const fmtChar     = item.displayFormat === 'text' ? 't' : item.displayFormat === 'slider' ? 's' : '';
        const lowEsc      = _cppStr(item.lowText || 'Low');
        const highEsc     = _cppStr(item.highText || 'High');
        const trailEsc    = _cppStr(item.trailingText || '');
        const textEsc     = _cppStr(item.text || '');
        out += '  parser.slider(' + _cmdVarName(item, baseNames) + '); // start Slider\n';
        if (disabledFlag) out += '  parser.print(F("!")); // disable this menu item\n';
        if (allFmt) out += '  parser.print(F("' + _cppStr(allFmt) + '"));' + fmtCmt + '\n';
        out += '  parser.print(\'`\');\n';
        if (item.pin && item.pin.invertOutput) {
          out += '  parser.print(swap01(' + intVar + ')); // output the current state 0 ' + _commentText(item.lowText || 'Low') + ' or 1 ' + _commentText(item.highText || 'High') + ' (swapped)\n';
        } else {
          out += '  parser.print(' + intVar + '); // output the current value \n';
        }
        out += '  parser.print(F("~' + textEsc + '~' + trailEsc + '~' + lowEsc + '\\\\' + highEsc + '~' + fmtChar + '"));\n';
        out += '  // Note the \\\\\\\\ inside the \' \'s to send \\\\ ...\n';
      } else if (item.type === 'pwm') {
        const intVar      = _intVarName(item, baseNames);
        const disabledFlag = item.formats.disabled ? '!' : '';
        const fmtChar     = item.displayFormat === 'text' ? 't' : item.displayFormat === 'slider' ? 's' : '';
        const textEsc     = _cppStr(item.text || '');
        const trailEsc    = _cppStr(item.trailingText || '');
        const maxScaleEsc = _cppStr(item.maxScaleStr || '');
        const minScaleEsc = _cppStr(item.minScaleStr || '');
        out += '  parser.slider(' + _cmdVarName(item, baseNames) + '); // start Slider\n';
        if (disabledFlag) out += '  parser.print(F("!")); // disable this menu item\n';
        if (allFmt) out += '  parser.print(F("' + _cppStr(allFmt) + '"));' + fmtCmt + '\n';
        out += '  parser.print(\'`\');\n';
        out += '  parser.print(' + intVar + '); // output the current value \n';
        out += '  parser.print(F("~' + textEsc + '~' + trailEsc + '`' + item.maxValue + '`' + item.minValue + '~' + maxScaleEsc + '~' + minScaleEsc + '~' + fmtChar + '"));\n';
      } else if (item.type === 'button') {
        const disabledFlag = item.formats.disabled ? '!' : '';
        const textVar      = _intVarName(item, baseNames);
        out += '  parser.button(' + _cmdVarName(item, baseNames) + '); // start Button\n';
        if (disabledFlag) out += '  parser.print(F("!")); // disable this menu item\n';
        if (allFmt) out += '  parser.print(F("' + _cppStr(allFmt) + '"));' + fmtCmt + '\n';
        out += '  parser.print(F("~"));\n';
        out += '  parser.print(' + textVar + '); // output the current text\n';
      } else if (item.type === 'chart') {
        const disabledFlag = item.formats.disabled ? '!' : '';
        const textEsc      = _cppStr(item.text || '');
        out += '  parser.button(' + _cmdVarName(item, baseNames) + '); // start Button (opens chart)\n';
        if (disabledFlag) out += '  parser.print(F("!")); // disable this menu item\n';
        if (allFmt) out += '  parser.print(F("' + _cppStr(allFmt) + '"));' + fmtCmt + '\n';
        out += '  parser.print(F("~' + textEsc + '"));\n';
      } else if (item.type === 'label') {
        const textVar = _intVarName(item, baseNames);
        out += '  parser.label(' + _cmdVarName(item, baseNames) + '); // start Label\n';
        if (allFmt) out += '  parser.print(F("' + _cppStr(allFmt) + '"));' + fmtCmt + '\n';
        out += '  parser.print(F("~"));\n';
        out += '  parser.print(' + textVar + '); // output the current text\n';
      } else if (item.type === 'onoffdisplay') {
        const intVar     = _intVarName(item, baseNames);
        const fmtChar    = item.displayFormat === 'text' ? 't' : item.displayFormat === 'slider' ? 's' : '';
        const lowEsc     = _cppStr(item.lowText || 'Off');
        const highEsc    = _cppStr(item.highText || 'On');
        const trailEsc   = _cppStr(item.trailingText || '');
        const textEsc    = _cppStr(item.text || '');
        out += '  parser.onOffDisplay(' + _cmdVarName(item, baseNames) + '); // start On/Off Display (outputs |!cmd)\n';
        if (allFmt) out += '  parser.print(F("' + _cppStr(allFmt) + '"));' + fmtCmt + '\n';
        out += '  parser.print(\'`\');\n';
        out += '  parser.print(' + intVar + '); // output the current state 0 ' + _commentText(item.lowText || 'Off') + ' or 1 ' + _commentText(item.highText || 'On') + '\n';
        out += '  parser.print(F("~' + textEsc + '~' + trailEsc + '~' + lowEsc + '\\\\' + highEsc + '~' + fmtChar + '"));\n';
        out += '  // Note the \\\\\\\\ inside the \' \'s to send \\\\ ...\n';
      } else if (item.type === 'datadisplay') {
        const intVar      = _intVarName(item, baseNames);
        const fmtChar     = item.displayFormat === 'text' ? 't' : item.displayFormat === 'slider' ? 's' : '';
        const textEsc     = _cppStr(item.text || '');
        const unitsEsc    = _cppStr(item.trailingText || '');
        const maxScaleEsc = _cppStr(item.maxScaleStr || '');
        const minScaleEsc = _cppStr(item.minScaleStr || '');
        out += '  parser.onOffDisplay(' + _cmdVarName(item, baseNames) + '); // start Data Display (outputs |!cmd)\n';
        if (allFmt) out += '  parser.print(F("' + _cppStr(allFmt) + '"));' + fmtCmt + '\n';
        out += '  parser.print(\'`\');\n';
        out += '  parser.print(' + intVar + '); // output the current value\n';
        out += '  parser.print(F("~' + textEsc + '~' + unitsEsc + '`' + item.maxValue + '`' + item.minValue + '~' + maxScaleEsc + '~' + minScaleEsc + '~' + fmtChar + '"));\n';
      } else if (item.type === 'submenu') {
        const textVar = _intVarName(item, baseNames);
        out += '  parser.button(' + _cmdVarName(item, baseNames) + '); // start Button (opens sub-menu)\n';
        if (allFmt) out += '  parser.print(F("' + _cppStr(allFmt) + '"));' + fmtCmt + '\n';
        out += '  parser.print(F("~"));\n';
        out += '  parser.print(' + textVar + '); // output the current text\n';
      } else if (item.type === 'drawing') {
        const disabledFlag = item.formats.disabled ? '!' : '';
        out += '  parser.print(F("|+")); // start Drawing\n';
        out += '  parser.print(' + _dwgCmdVarName(item, baseNames) + '); // drawing menu item cmd -- \'' + _labelComment(item) + '\'\n';
        if (disabledFlag) out += '  parser.print(F("!")); // disable this menu item\n';
        if (allFmt) out += '  parser.print(F("' + _cppStr(allFmt) + '"));' + fmtCmt + '\n';
        out += '  parser.print(F("~"));\n';
        if (_dwgIsLinked(item)) {
          out += '  parser.print(' + _dwgVarName(item) + '); // the drawing\'s loadCmd\n';
        } else {
          out += '  // MISSING: dwg \'' + item.dwgName + '\' is not currently loaded -- load it and regenerate:\n' +
                 '  // parser.print(' + _dwgVarName(item) + '); // the drawing\'s loadCmd\n';
        }
      }
    }

    out += '  parser.endOfMsg();  // close pfod message. Send }\n';
    out += '}\n';
    out += '\n';

    // sendMainMenuUpdate -- buttons/labels/charts/submenus/the prompt rarely
    // change, so they are left out of the update by default to keep it small
    // (only the pin-connectable onoff/pwm/onoffdisplay/datadisplay values and
    // drawings, whose own content can change, are resent). A device that DOES
    // need one of those pushed via the lightweight {;} path can override this
    // virtual method in its own subclass and add the relevant
    // parser.label(...)/parser.button(...)/prompt-header lines itself --
    // sendMainMenu() (the full {,} resend) always carries their current value.
    out += 'void pfodMainMenu::sendMainMenuUpdate(pfodParser& parser) {\n';
    out += '  parser.menuUpdate();  // start an Update Menu pfod message. Send {;\n';
    out += '  // send menu items that should be updated\n';

    for (const item of items) {
      if (item.type === 'onoff') {
        const intVar      = _intVarName(item, baseNames);
        const disabledFlag = item.formats.disabled ? '!' : '';
        out += '  parser.slider(' + _cmdVarName(item, baseNames) + '); // start Slider\n';
        if (disabledFlag) out += '  parser.print(F("!")); // disable this menu item\n';
        out += '  parser.print(\'`\');\n';
        if (item.pin && item.pin.invertOutput) {
          out += '  parser.print(swap01(' + intVar + ')); // output the current state 0 ' + _commentText(item.lowText || 'Low') + ' or 1 ' + _commentText(item.highText || 'High') + ' (swapped)\n';
        } else {
          out += '  parser.print(' + intVar + '); // output the current value \n';
        }
      } else if (item.type === 'pwm') {
        const intVar      = _intVarName(item, baseNames);
        const disabledFlag = item.formats.disabled ? '!' : '';
        out += '  parser.slider(' + _cmdVarName(item, baseNames) + '); // start Slider\n';
        if (disabledFlag) out += '  parser.print(F("!")); // disable this menu item\n';
        out += '  parser.print(\'`\');\n';
        out += '  parser.print(' + intVar + '); // output the current value \n';
      } else if (item.type === 'onoffdisplay') {
        const intVar = _intVarName(item, baseNames);
        out += '  parser.onOffDisplay(' + _cmdVarName(item, baseNames) + '); // start On/Off Display (outputs |!cmd)\n';
        out += '  parser.print(\'`\');\n';
        out += '  parser.print(' + intVar + '); // output the current state\n';
      } else if (item.type === 'datadisplay') {
        const intVar = _intVarName(item, baseNames);
        out += '  parser.onOffDisplay(' + _cmdVarName(item, baseNames) + '); // start Data Display (outputs |!cmd)\n';
        out += '  parser.print(\'`\');\n';
        out += '  parser.print(' + intVar + '); // output the current value\n';
      } else if (item.type === 'drawing') {
        const disabledFlag = item.formats.disabled ? '!' : '';
        out += '  parser.print(F("|+")); // drawing menu item update\n';
        out += '  parser.print(' + _dwgCmdVarName(item, baseNames) + '); // -- \'' + _labelComment(item) + '\'\n';
        if (disabledFlag) out += '  parser.print(F("!")); // disable this menu item\n';
      }
    }

    out += '  parser.endOfMsg();  // close pfod message. Send }\n';
    out += '  // ============ end of menu ===========\n';
    out += '}\n';
    out += '\n';

    for (const item of items) {
      if (item.type === 'datadisplay' && item.pin && item.pin.name) {
        const intVar   = _intVarName(item, baseNames);
        const pinConst = _pinConstName(item, baseNames);
        const adcTimer = _itemBase(item, baseNames) + '_adcTimer';
        const readFn   = _itemBase(item, baseNames) + '_readADC';
        out += 'void ' + readFn + '() {\n';
        out += '  if (' + adcTimer + '.justFinished()) {\n';
        out += '    ' + adcTimer + '.repeat(); // restart timer, without drift\n';
        out += '    ' + intVar + ' = analogRead(' + pinConst + ');  // read ADC input\n';
        out += '  }\n';
        out += '}\n';
        out += '\n';
      }
    }
    for (const item of items) {
      if (item.type === 'onoff' && item.pulse && item.pulse !== 'none') {
        const cmdVar    = _cmdVarName(item, baseNames);
        const intVar    = _intVarName(item, baseNames);
        const returnVal = item.pulse === 'low' ? 1 : 0;
        const returnLvl = returnVal ? 'HIGH' : 'LOW';
        out += 'static void ' + cmdVar + '_checkPulse() {\n';
        out += '  if (' + cmdVar + '_pulseRunning && ((millis() - ' + cmdVar + '_pulseStartTime) > ' + cmdVar + '_PULSE_LENGTH)) {\n';
        out += '    ' + cmdVar + '_pulseRunning = false; // timer finished\n';
        out += '    ' + intVar + ' = ' + returnVal + ';  // return output to ' + returnLvl + '\n';
        if (item.pin && item.pin.name) {
          out += '    ' + _pinWriteFn(item.pin.type) + '(' + _pinConstName(item, baseNames) + ',' + intVar + '); // update output pin\n';
        }
        out += '  }\n';
        out += '}\n';
        out += '\n';
      }
    }
    if (_needsSwap01(items)) {
      out += 'static int swap01(int in) {\n';
      out += '  return (in==0)?1:0;\n';
      out += '}\n';
      out += '\n';
    }

    // Free-function bridge. Serial/BLE .ino pass their own &parser as the
    // priming parser; HTTP/TCP .ino have no parser at init time, so pass
    // none and get one temporary priming parser for the whole init tree,
    // created in a separate noinline function so the Serial/BLE path never
    // reserves its stack frame (and the linker drops it when unused).
    out += '// The only place a priming pfodParser is created. noinline keeps it out of\n';
    out += '// init_pfodMainMenu()\'s own stack frame, so the Serial/BLE path never reserves it.\n';
    out += 'static void __attribute__((noinline)) init_pfodMainMenuWithTempParser(pfodCloseConnectionPtr _closeConnectionFnPtr) {\n';
    out += '  pfodParser primingParser; // io NULL, so its output is discarded\n';
    out += '  ' + _mainMenuAccessor() + '.init(_closeConnectionFnPtr, primingParser); // NULL closeFn is fine, it is stored as is\n';
    out += '}\n\n';
    out += '// HTTP/TCP: no sketch parser at init time, so prime via one temporary parser.\n';
    out += 'handle_mainMenuFnPtr init_pfodMainMenu(pfodCloseConnectionPtr _closeConnectionFnPtr) {\n';
    out += '  init_pfodMainMenuWithTempParser(_closeConnectionFnPtr);\n';
    out += '  return handle_pfodMainMenu;\n';
    out += '}\n\n';
    out += '// Serial/BLE: prime via the sketch\'s own parser (muted while priming).\n';
    out += 'handle_mainMenuFnPtr init_pfodMainMenu(pfodCloseConnectionPtr _closeConnectionFnPtr, pfodParser& primingParser) {\n';
    out += '  ' + _mainMenuAccessor() + '.init(_closeConnectionFnPtr, primingParser); // NULL closeFn is fine, it is stored as is\n';
    out += '  return handle_pfodMainMenu;\n';
    out += '}\n\n';
    out += 'void handle_pfodMainMenu(pfodParser& parser) {\n';
    out += '  ' + _mainMenuAccessor() + '.handle(parser);\n';
    out += '}\n';
    out += '// ============= end generated code =========\n';
    out += '\n';
    return out;
  }

  // ── Sub-menu class generator ──────────────────────────────────────
  // One SubMenu_<ident> class per sub-menu item, any nesting depth --
  // the class-per-sub-menu counterpart of pfodMainMenu, minus the free-
  // function bridge (nothing external needs to reach a sub-menu except
  // its owning level, via the global instance directly). Recurses into
  // any nested sub-sub-menus first so their own files are ready to
  // bundle alongside this one.
  //
  // @param {object} item   the 'submenu' item owning this sub-menu
  // @param {Map}    names  _collectSubMenuNames(state) result
  // @param {object} state
  // @returns {{className: string, varName: string, h: string,
  //            cpp: string, childFiles: Array<{filename, content}>}}
  function _generateSubMenuFiles(item, names, state) {
    const info      = names.get(item);
    const className = info.className;
    const varName   = info.varName;
    const subMenu   = item.subMenu;
    const items     = subMenu.items;
    const label     = _cppStr((item.text || '').replace(/\n/g, ' ').trim() || 'sub-menu');

    const childSubs = items.filter(i => i.type === 'submenu' && i.subMenu);
    let childFiles = [];
    const childGens = childSubs.map(child => _generateSubMenuFiles(child, names, state));
    childGens.forEach((gen) => {
      childFiles.push({ filename: gen.className + '.h',   content: gen.h });
      childFiles.push({ filename: gen.className + '.cpp', content: gen.cpp });
      childFiles = childFiles.concat(gen.childFiles);
    });

    const charts   = items.filter(i => i.type === 'chart');
    const drawings = items.filter(i => i.type === 'drawing');
    const baseNames = _collectBaseNames(state);
    const hookNames = _computeHookNames(items, baseNames);
    const guard = _cppId(className).toUpperCase();

    // ── .h ──
    let h = _fileHeader(state);
    h += '#ifndef ' + guard + '_H\n';
    h += '#define ' + guard + '_H\n';
    h += '// ' + className + '.h -- generated by pfodWeb Generate Code, fully\n';
    h += '// mechanical/regenerated -- see ' + className + '.cpp for hook bodies.\n';
    h += '#include <pfodParser.h>\n';
    h += '\n';
    h += 'class ' + className + ' {\n';
    h += '  public:\n';
    h += '    ' + className + '();\n';
    // virtual for the same reason the main menu's are: the parent reaches
    // this object only through get_<varName>(), so a subclass supplied there
    // is only actually used if every call dispatches.
    h += '    // init() primes this sub-menu and its drawings/nested sub-menus by sending each\n';
    h += '    // once to primingParser, muted with setStream(NULL) for the duration and then\n';
    h += '    // restored. Subclasses overriding init() must use this same signature\n';
    h += '    // (mark it override) and chain with ' + className + '::init(primingParser).\n';
    h += '    virtual void init(pfodParser& primingParser);\n';
    h += '    virtual void sendMenu(pfodParser &parser);\n';
    h += '    virtual void sendMenuUpdate(pfodParser &parser);\n';
    h += '    virtual bool handleCmd(pfodParser &parser, uint8_t cmd, uint8_t *pfodFirstArg, long *pfodLongRtn);\n';
    if (_subtreeHasChart(subMenu)) {
      h += '    virtual void tickCharts(pfodParser &parser); // streams this level\'s own charts + every nested sub-menu\'s\n';
    }
    if (_subtreeHasPulse(subMenu)) {
      h += '    virtual void tickPulses(); // checks this level\'s own pulse timers + every nested sub-menu\'s\n';
    }
    for (const cItem of charts) {
      h += '    virtual void ' + _chartPrefix(cItem, baseNames) + '_sendData(pfodParser &parser); // ' + _subMenuNote(label) + 'chart -- \'' + _labelComment(cItem) + '\'\n';
    }
    h += '  protected:\n';
    h += _declareHookLines(items, hookNames, label);
    // pfodAutoCmd members — one per item at this sub-menu level. Matches
    // dwgArduinoExport.js's own _generateHeader() / _generateH()'s own
    // main-menu pfodAutoCmd members above.  protected, alongside the hooks,
    // so a subclass overriding sendMenu()/handleCmd() can name the cmd of
    // any item it wants to send or handle itself -- private would make the
    // override impossible to write.
    for (const sItem of items) {
      const sLabel = _labelComment(sItem);
      if (sItem.type === 'drawing') {
        h += '    pfodAutoCmd ' + _dwgCmdVarName(sItem, baseNames) + '; // ' + _subMenuNote(label) + 'drawing -- \'' + sLabel + '\'\n';
      } else {
        h += '    pfodAutoCmd ' + _cmdVarName(sItem, baseNames) + '; // ' + _subMenuNote(label) + sItem.type + ' -- \'' + sLabel + '\'\n';
      }
    }
    h += '  private:\n';
    h += '    bool initialized;\n';
    h += '};\n';
    h += '\n';
    h += '// The sub-menu object its parent menu uses.  To add your own behaviour,\n';
    h += '// subclass ' + className + ', define your own instance, and define this\n';
    h += '// function in YOUR .cpp to return it -- the weak default in\n';
    h += '// ' + className + '.cpp is then replaced at link time and NONE of these\n';
    h += '// generated files need editing:\n';
    h += '//     My' + className + ' my' + className + ';\n';
    h += '//     ' + className + '& get_' + varName + '() { return my' + className + '; }\n';
    h += '// The unused default instance then never has init() called on it.\n';
    h += className + '& get_' + varName + '();\n';
    h += 'extern ' + className + ' ' + varName + '; // the default instance\n';
    h += '#endif\n';

    // ── .cpp ──
    let cpp = _fileHeader(state);
    cpp += '// ' + className + '.cpp -- generated by pfodWeb Generate Code\n';
    cpp += '// Arduino code for sub-menu: ' + _commentText(label) + '\n';
    cpp += '\n';
    cpp += '#include "' + className + '.h"\n';
    // No 'src/' subfolder in this (no-Base-split) design -- SubMenu_*.cpp
    // lives in the same flat sketch folder as every other generated
    // file, so a plain quoted include (not '../') is correct here, same
    // as pfodMainMenu.cpp's own includes.
    for (const child of childSubs) {
      const childPrompt = _cppStr((child.subMenu.promptText || '').replace(/\n/g, ' ').trim() || (child.text || '').replace(/\n/g, ' ').trim());
      cpp += '#include "' + names.get(child).className + '.h" // sub-menu -- \'' + childPrompt + '\'\n';
    }
    // No <pfodDwgs.h> / <pfodDrawing.h> here either -- each Dwg_<name>.h
    // below already pulls in what a drawing needs, same as _generateCpp's
    // own pfodMainMenu.cpp includes above.
    if (drawings.length > 0) {
      for (const dItem of drawings) {
        if (_dwgIsLinked(dItem)) {
          cpp += '#include "' + _dwgClassName(dItem) + '.h"\n';
        } else {
          cpp += '// MISSING: dwg \'' + dItem.dwgName + '\' is not currently loaded --\n' +
                 '// load it and regenerate to include this line:\n' +
                 '// #include "' + _dwgClassName(dItem) + '.h"\n';
        }
      }
    }
    if (charts.length > 0) {
      cpp += '// plot_msOffset/clearPlot live in pfodMainMenu.cpp -- shared across\n';
      cpp += '// every chart in the whole design, regardless of which sub-menu it\'s in.\n';
      cpp += 'extern unsigned long plot_msOffset;\n';
      cpp += 'extern bool clearPlot;\n';
      cpp += 'float getPlotVarScaling(long varMax, long varMin, float displayMax, float displayMin);\n';
    }
    cpp += '\n';

    // Pin constants for this level's own pinned items, and for any chart
    // plot wired to an analog input -- same shape as _generateCpp's own
    // 'Pin settings' block, which only ever emitted the MAIN menu's items.
    // A sub-menu's onoff/pwm hook body writes its pin the same way, so the
    // constant has to be declared in this translation unit too.
    const pinnedItems = items.filter(i => i.pin && i.pin.name &&
                                     (i.type === 'onoff' || i.type === 'pwm'));
    const plotPinLines = [];
    for (const cItem of charts) {
      const prefix = _chartPrefix(cItem, baseNames);
      for (let n = 1; n <= 3; n++) {
        const p = cItem.plots[n - 1];
        if (p.pin && p.pin.name) {
          const plotLabel = _cppStr((p.plotLabel || '').replace(/\n/g, ' ').trim() || ('plot ' + n));
          plotPinLines.push('const int ' + prefix + '_plot_' + n + '_pin = ' + p.pin.codeName +
            '; // name the analog input pin for \'' + plotLabel + '\'\n');
        }
      }
    }
    if (pinnedItems.length > 0 || plotPinLines.length > 0) {
      cpp += '// Pin settings\n';
      for (const sItem of pinnedItems) {
        const pinLabel = _cppStr((sItem.text || '').replace(/\n/g, ' ').trim() || sItem.type);
        cpp += 'const int ' + _pinConstName(sItem, baseNames) + ' = ' + sItem.pin.codeName +
          '; // name the ' + sItem.pin.type.replace(/_/g, ' ') + ' pin for \'' + pinLabel + '\'\n';
      }
      plotPinLines.forEach((line) => { cpp += line; });
      cpp += '\n';
    }

    cpp += 'static const unsigned long refresh_ms = ' + subMenu.refresh_ms + ';\n';
    cpp += 'const char* ' + className + '_promptText_var = "' + _cppStr(subMenu.promptText || '') + '"; // current prompt text -- change this + call sendMenu() or sendMenuUpdate() to update the prompt\n';
    if (_needsSwap01(items)) {
      cpp += 'static int swap01(int in);\n';
    }
    cpp += '\n';

    // variable declarations for this level's own stateful items (onoff /
    // pwm / label text) — the pfodAutoCmd for each item is now a class
    // member instead (see the .h section above).  An onoff on an inverting
    // pin stores the SWAPPED initial value, matching _generateCpp's own
    // initVar.
    for (const sItem of items) {
      const sLabel = _cppStr((sItem.text || '').replace(/\n/g, ' ').trim() || sItem.type);
      if (sItem.type === 'label') {
        cpp += 'const char* ' + _intVarName(sItem, baseNames) + ' = "' + _cppStr(sItem.text || '') + '"; // current text for \'' + sLabel + '\' -- change this + call sendMenu() to update the label (see docs/pfodAI-guide.md §6.3a to also push it via sendMenuUpdate())\n';
      } else if (sItem.type === 'button') {
        cpp += 'const char* ' + _intVarName(sItem, baseNames) + ' = "' + _cppStr(sItem.text || '') + '"; // current text for \'' + sLabel + '\' -- change this + call sendMenu() to update the button\n';
      } else if (sItem.type === 'submenu') {
        cpp += 'const char* ' + _intVarName(sItem, baseNames) + ' = "' + _cppStr(sItem.text || '') + '"; // current text for \'' + sLabel + '\' -- change this + call sendMenu() to update the sub-menu button\n';
      } else if (sItem.type === 'onoff') {
        const initVar = (sItem.pin && sItem.pin.invertOutput)
          ? (sItem.current === 0 ? 1 : 0) : sItem.current;
        cpp += 'int ' + _intVarName(sItem, baseNames) + ' = ' + initVar + '; // \'' + sLabel + '\'\n';
        if (_itemHasPulse(sItem)) {
          const cmdVar    = _cmdVarName(sItem, baseNames);
          const pulseSecs = (sItem.pulse_ms / 1000.0).toFixed(1);
          cpp += 'static unsigned long ' + cmdVar + '_pulseStartTime=0; // the time when ' + cmdVar + ' pulse started -- \'' + sLabel + '\'\n';
          cpp += 'static bool ' + cmdVar + '_pulseRunning = false; // true when ' + cmdVar + ' pulse running -- \'' + sLabel + '\'\n';
          cpp += 'static unsigned long ' + cmdVar + '_PULSE_LENGTH = ' + sItem.pulse_ms + '; // ' + pulseSecs + ' secs -- \'' + sLabel + '\'\n';
          cpp += 'static void ' + cmdVar + '_checkPulse(); // \'' + sLabel + '\'\n';
        }
      } else if (sItem.type === 'pwm') {
        cpp += 'int ' + _intVarName(sItem, baseNames) + ' = ' + sItem.minValue + '; // \'' + sLabel + '\'\n';
      }
    }
    cpp += '\n';

    // Each linked dwg's own global instance (Dwg_X dwg_X;) is defined
    // exactly once, in that dwg's own Dwg_X.cpp — its Dwg_X.h (already
    // #included above) declares it `extern`, which is all this file
    // needs. Declaring a second real instance here (as this used to)
    // would be a duplicate definition and fail to link.

    for (const cItem of charts) {
      const prefix = _chartPrefix(cItem, baseNames);
      const chartLabel = _cppStr((cItem.text || '').replace(/\n/g, ' ').trim() || 'chart');
      cpp += '// plotting data variables for \'' + chartLabel + '\'\n';
      for (let n = 1; n <= 3; n++) {
        const p = cItem.plots[n - 1];
        const plotLabel = _cppStr((p.plotLabel || '').replace(/\n/g, ' ').trim() || ('plot ' + n));
        const plotNote = ' // chart \'' + chartLabel + '\' -- plot \'' + plotLabel + '\'\n';
        cpp += 'static int ' + prefix + '_plot_' + n + '_varMin = ' + p.dataRangeMin + ';' + plotNote;
        cpp += 'static int ' + prefix + '_plot_' + n + '_var = ' + prefix + '_plot_' + n + '_varMin;' + plotNote;
        cpp += 'static float ' + prefix + '_plot_' + n + '_scaling;' + plotNote;
        cpp += 'static float ' + prefix + '_plot_' + n + '_varDisplayMin = ' + _floatLit(p.displayMin) + ';' + plotNote;
      }
      const intervalIdx   = chartDataIntervalIdx(cItem);
      const intervalMs    = CHART_DATA_INTERVALS[intervalIdx];
      const intervalLabel = CHART_DATA_INTERVAL_LABELS[intervalIdx];
      cpp += 'static pfodDelay ' + prefix + '_plotDataTimer; // plot data timer -- \'' + chartLabel + '\'\n';
      cpp += 'static unsigned long ' + prefix + '_PLOT_DATA_INTERVAL = ' + intervalMs + ';// ms == ' + intervalLabel + ', edit this to change the plot data interval -- \'' + chartLabel + '\'\n';
    }
    if (charts.length > 0) cpp += '\n';

    cpp += className + ' ' + varName + ';\n';
    cpp += '// weak: defining this function in any other .cpp replaces it, which is\n';
    cpp += '// how a subclass takes over without editing this file -- see ' + className + '.h\n';
    cpp += className + '& __attribute__((weak)) get_' + varName + '() { return ' + varName + '; }\n\n';

    // Per-item action hook bodies.  Emitted as the FIRST methods in the
    // file (same as pfodMainMenu.cpp's own hook bodies): these are what the
    // user edits, so they go above the fully-generated machinery
    // (constructor / init / sendMenu* / handleCmd / tickCharts).  The plot
    // statics and the getPlotVarScaling forward declaration they reference
    // are all emitted above this point.
    for (const sItem of items) {
      const hookName = hookNames.get(sItem);
      if (!hookName) continue;
      if      (sItem.type === 'onoff')  cpp += _onoffHookBody(sItem, className, hookName, baseNames);
      else if (sItem.type === 'pwm')    cpp += _pwmHookBody(sItem, className, hookName, baseNames);
      else if (sItem.type === 'button') cpp += _buttonHookBody(sItem, className, hookName);
      else if (sItem.type === 'chart')  cpp += _chartReadPlotDataHookBody(sItem, className, hookName, baseNames);
    }

    cpp += className + '::' + className + '() {\n';
    cpp += '  initialized = false;\n';
    cpp += '}\n\n';

    cpp += 'void ' + className + '::init(pfodParser& primingParser) {\n';
    cpp += '  if (initialized) {\n';
    cpp += '    return;\n';
    cpp += '  }\n';
    cpp += '  initialized = true;\n';
    // Configure this level's own pins and drive them to their initial
    // value -- same shape as _generateCpp's own init(), which only ever
    // did this for the MAIN menu's items.
    for (const sItem of items) {
      if (!(sItem.pin && sItem.pin.name)) continue;
      const sLabel   = _cppStr((sItem.text || '').replace(/\n/g, ' ').trim() || sItem.type);
      const pinConst = _pinConstName(sItem, baseNames);
      const intVar   = _intVarName(sItem, baseNames);
      if (sItem.type === 'onoff') {
        const initVar   = sItem.pin.invertOutput ? (sItem.current === 0 ? 1 : 0) : sItem.current;
        const initLevel = initVar ? 'HIGH' : 'LOW';
        cpp += '  pinMode(' + pinConst + ', ' + _pinModeStr(sItem.pin.type) + '); // ' + sItem.pin.type.replace(/_/g, ' ') + ' for \'' + sLabel + '\' is initially ' + initLevel + ',\n';
        cpp += '  ' + _pinWriteFn(sItem.pin.type) + '(' + pinConst + ',' + intVar + '); // set output\n';
      } else if (sItem.type === 'pwm') {
        cpp += '  pinMode(' + pinConst + ', OUTPUT); // output for \'' + sLabel + '\' is initially ' + sItem.minValue + ',\n';
        cpp += '  ' + _pinWriteFn(sItem.pin.type) + '(' + pinConst + ',' + intVar + '); // set output\n';
      }
    }
    for (const cItem of charts) {
      const prefix = _chartPrefix(cItem, baseNames);
      const chartLabel = _cppStr((cItem.text || '').replace(/\n/g, ' ').trim() || 'chart');
      cpp += '\n';
      cpp += '  // calculate the plot vars scaling here once to reduce computation\n';
      for (let n = 1; n <= 3; n++) {
        const p = cItem.plots[n - 1];
        const plotLabel = _cppStr((p.plotLabel || '').replace(/\n/g, ' ').trim() || ('plot ' + n));
        cpp += '  ' + prefix + '_plot_' + n + '_scaling = getPlotVarScaling(' + p.dataRangeMax + ',' +
               prefix + '_plot_' + n + '_varMin,' + _floatLit(p.displayMax) + ',' +
               prefix + '_plot_' + n + '_varDisplayMin); // chart \'' + chartLabel + '\' -- plot \'' + plotLabel + '\'\n';
      }
      cpp += '  ' + prefix + '_plotDataTimer.start(' + prefix + '_PLOT_DATA_INTERVAL); // start plot timer -- \'' + chartLabel + '\'\n';
    }
    // Prime this level's own pfodAutoCmds, exactly as pfodMainMenu::init()
    // does for the top level -- see the note there. sendMenu() rather than
    // sendMainMenu(): a sub-menu sends itself with {, under its own method.
    // Before its own drawings and nested sub-menus, for the same reason.
    cpp += '  // Primes this sub-menu by sending it once to primingParser, muted with\n' +
           '  // setStream(NULL) so nothing reaches a client, then the stream is restored.\n' +
           '  // Runs BEFORE the drawings and nested sub-menus below, which are passed the\n' +
           '  // same parser.\n' +
           '  pfodStream* savedStream = primingParser.getPfodAppStream();\n' +
           '  primingParser.setStream(NULL);  // priming output is discarded\n' +
           '  sendMenu(primingParser);  // before any included dwgs or submenus to match later gets higher idx\n' +
           '  primingParser.setStream(savedStream);\n\n';
    for (const dItem of drawings) {
      const dLabel = _cppStr((dItem.text || '').replace(/\n/g, ' ').trim() || 'drawing');
      if (_dwgIsLinked(dItem)) {
        cpp += '  ' + _dwgVarName(dItem) + '.init(primingParser); // initialize drawing -- \'' + dLabel + '\'\n';
      } else {
        cpp += '  // MISSING: dwg \'' + dItem.dwgName + '\' is not currently loaded -- load it and regenerate:\n' +
               '  // ' + _dwgVarName(dItem) + '.init(primingParser); // initialize drawing -- \'' + dLabel + '\'\n';
      }
    }
    for (const child of childSubs) {
      const childPrompt = _cppStr((child.subMenu.promptText || '').replace(/\n/g, ' ').trim() || (child.text || '').replace(/\n/g, ' ').trim());
      cpp += '  ' + _subMenuAccessor(names.get(child)) + '.init(primingParser); // initialize nested sub-menu -- \'' + childPrompt + '\'\n';
    }
    cpp += '}\n\n';

    // sendMenu -- full {, menu, format strings included.
    const promptFmtStr = DesignerEditPrompt.buildPromptScreenFormat(subMenu.promptFormat);
    cpp += 'void ' + className + '::sendMenu(pfodParser& parser) {\n';
    cpp += '  parser.menu();  // start a Menu screen pfod message.  Send {,\n';
    cpp += '  parser.print(F("' + _cppStr(promptFmtStr) + '~"));' + _fmtComment(subMenu.promptFormat) + '\n';
    cpp += '  parser.print(' + className + '_promptText_var); // output the current prompt text\n';
    cpp += '  parser.sendRefreshAndVersion(refresh_ms);\n';
    for (const sItem of items) {
      const sLabel = _cppStr((sItem.text || '').replace(/\n/g, ' ').trim() || sItem.type);
      const sEff     = _effectiveFmt(sItem.formats, subMenu.promptFormat);
      const sSlotFmt  = designerItemPrefix(sEff);
      const sInlineFmt = designerInlineFormat(sEff);
      const sAllFmt  = sSlotFmt + sInlineFmt;
      const sFmtCmt  = _fmtComment(sEff);
      if (sItem.type === 'button') {
        const sDisabledFlag = sItem.formats.disabled ? '!' : '';
        const sTextVar = _intVarName(sItem, baseNames);
        cpp += '  parser.button(' + _cmdVarName(sItem, baseNames) + '); // start Button -- \'' + sLabel + '\'\n';
        if (sDisabledFlag) cpp += '  parser.print(F("!")); // disable this menu item\n';
        if (sAllFmt) cpp += '  parser.print(F("' + _cppStr(sAllFmt) + '"));' + sFmtCmt + '\n';
        cpp += '  parser.print(F("~"));\n';
        cpp += '  parser.print(' + sTextVar + '); // output the current text\n';
      } else if (sItem.type === 'label') {
        const sTextVar = _intVarName(sItem, baseNames);
        cpp += '  parser.label(' + _cmdVarName(sItem, baseNames) + '); // start Label -- \'' + sLabel + '\'\n';
        if (sAllFmt) cpp += '  parser.print(F("' + _cppStr(sAllFmt) + '"));' + sFmtCmt + '\n';
        cpp += '  parser.print(F("~"));\n';
        cpp += '  parser.print(' + sTextVar + '); // output the current text\n';
      } else if (sItem.type === 'onoff') {
        const sIntVar  = _intVarName(sItem, baseNames);
        const sFmtChar = sItem.displayFormat === 'text' ? 't' : sItem.displayFormat === 'slider' ? 's' : '';
        const sDisabledFlag = sItem.formats.disabled ? '!' : '';
        cpp += '  parser.slider(' + _cmdVarName(sItem, baseNames) + '); // start Slider -- \'' + sLabel + '\'\n';
        if (sDisabledFlag) cpp += '  parser.print(F("!")); // disable this menu item\n';
        if (sAllFmt) cpp += '  parser.print(F("' + _cppStr(sAllFmt) + '"));' + sFmtCmt + '\n';
        cpp += '  parser.print(\'`\');\n';
        cpp += '  parser.print(' + sIntVar + '); // output the current value\n';
        cpp += '  parser.print(F("~' + _cppStr(sItem.text || '') + '~' + _cppStr(sItem.trailingText || '') + '~' + _cppStr(sItem.lowText || 'Low') + '\\\\' + _cppStr(sItem.highText || 'High') + '~' + sFmtChar + '"));\n';
      } else if (sItem.type === 'pwm') {
        const sIntVar  = _intVarName(sItem, baseNames);
        const sFmtChar = sItem.displayFormat === 'text' ? 't' : sItem.displayFormat === 'slider' ? 's' : '';
        const sDisabledFlag = sItem.formats.disabled ? '!' : '';
        cpp += '  parser.slider(' + _cmdVarName(sItem, baseNames) + '); // start Slider -- \'' + sLabel + '\'\n';
        if (sDisabledFlag) cpp += '  parser.print(F("!")); // disable this menu item\n';
        if (sAllFmt) cpp += '  parser.print(F("' + _cppStr(sAllFmt) + '"));' + sFmtCmt + '\n';
        cpp += '  parser.print(\'`\');\n';
        cpp += '  parser.print(' + sIntVar + '); // output the current value\n';
        cpp += '  parser.print(F("~' + _cppStr(sItem.text || '') + '~' + _cppStr(sItem.trailingText || '') + '`' + sItem.maxValue + '`' + sItem.minValue + '~' + _cppStr(sItem.maxScaleStr || '') + '~' + _cppStr(sItem.minScaleStr || '') + '~' + sFmtChar + '"));\n';
      } else if (sItem.type === 'chart') {
        const sDisabledFlag = sItem.formats.disabled ? '!' : '';
        const sTextEsc = _cppStr(sItem.text || '');
        cpp += '  parser.button(' + _cmdVarName(sItem, baseNames) + '); // start Button (opens chart) -- \'' + sLabel + '\'\n';
        if (sDisabledFlag) cpp += '  parser.print(F("!")); // disable this menu item\n';
        if (sAllFmt) cpp += '  parser.print(F("' + _cppStr(sAllFmt) + '"));' + sFmtCmt + '\n';
        cpp += '  parser.print(F("~' + sTextEsc + '"));\n';
      } else if (sItem.type === 'submenu') {
        const sTextVar = _intVarName(sItem, baseNames);
        cpp += '  parser.button(' + _cmdVarName(sItem, baseNames) + '); // start Button (opens nested sub-menu) -- \'' + sLabel + '\'\n';
        if (sAllFmt) cpp += '  parser.print(F("' + _cppStr(sAllFmt) + '"));' + sFmtCmt + '\n';
        cpp += '  parser.print(F("~"));\n';
        cpp += '  parser.print(' + sTextVar + '); // output the current text\n';
      } else if (sItem.type === 'drawing') {
        const sDisabledFlag = sItem.formats.disabled ? '!' : '';
        cpp += '  parser.print(F("|+")); // start Drawing -- \'' + sLabel + '\'\n';
        cpp += '  parser.print(' + _dwgCmdVarName(sItem, baseNames) + '); // drawing menu item cmd -- \'' + sLabel + '\'\n';
        if (sDisabledFlag) cpp += '  parser.print(F("!")); // disable this menu item\n';
        if (sAllFmt) cpp += '  parser.print(F("' + _cppStr(sAllFmt) + '"));' + sFmtCmt + '\n';
        cpp += '  parser.print(F("~"));\n';
        if (_dwgIsLinked(sItem)) {
          cpp += '  parser.print(' + _dwgVarName(sItem) + '); // the drawing\'s loadCmd\n';
        } else {
          cpp += '  // MISSING: dwg \'' + sItem.dwgName + '\' is not currently loaded -- load it and regenerate:\n' +
                 '  // parser.print(' + _dwgVarName(sItem) + '); // the drawing\'s loadCmd\n';
        }
      }
      // onoffdisplay, datadisplay sub-menu items not currently supported
      // (matches the flat generator's own pre-existing scope, unchanged).
    }
    cpp += '  parser.endOfMsg();\n';
    cpp += '}\n\n';

    // sendMenuUpdate -- buttons/labels/charts/submenus/the prompt rarely
    // change, so they are left out of the update by default to keep it small
    // (only the pin-connectable onoff/pwm values and drawings, whose own
    // content can change, are resent). A device that DOES need one of those
    // pushed via the lightweight {;} path can override this virtual method in
    // its own subclass and add the relevant lines itself -- sendMenu() (the
    // full {,} resend) always carries their current value.
    cpp += 'void ' + className + '::sendMenuUpdate(pfodParser& parser) {\n';
    cpp += '  parser.menuUpdate();  // start an Update Menu pfod message. Send {;\n';
    cpp += '  // send menu items that should be updated\n';
    for (const sItem of items) {
      if (sItem.type === 'onoff') {
        cpp += '  parser.slider(' + _cmdVarName(sItem, baseNames) + '); // start Slider\n';
        cpp += '  parser.print(\'`\');\n';
        cpp += '  parser.print(' + _intVarName(sItem, baseNames) + '); // output the current value\n';
      } else if (sItem.type === 'pwm') {
        cpp += '  parser.slider(' + _cmdVarName(sItem, baseNames) + '); // start Slider\n';
        cpp += '  parser.print(\'`\');\n';
        cpp += '  parser.print(' + _intVarName(sItem, baseNames) + '); // output the current value\n';
      } else if (sItem.type === 'drawing') {
        const sDisabledFlag = sItem.formats.disabled ? '!' : '';
        cpp += '  parser.print(F("|+")); // drawing menu item update\n';
        cpp += '  parser.print(' + _dwgCmdVarName(sItem, baseNames) + '); // -- \'' + _labelComment(sItem) + '\'\n';
        if (sDisabledFlag) cpp += '  parser.print(F("!")); // disable this menu item\n';
      }
    }
    cpp += '  parser.endOfMsg();\n';
    cpp += '}\n\n';

    // handleCmd -- own items' mechanical dispatch, chains to any nested
    // child sub-menu's own handleCmd before giving up.
    cpp += 'bool ' + className + '::handleCmd(pfodParser &parser, uint8_t cmd, uint8_t *pfodFirstArg, long *pfodLongRtn) {\n';
    cpp += '  (void)cmd;\n';
    cpp += '  if (false) {\n';
    cpp += '    // never taken -- keeps every real branch below in a uniform "} else if" shape\n';
    const ctx = {
      indent:         '  ', // the chain is at handleCmd()'s own top level
      longRtnAddr:    'pfodLongRtn',
      longRtnDeref:   '(*pfodLongRtn)',
      sendUpdateCall: 'sendMenuUpdate(parser)',
      returnTrue:     'return true;\n',
      hookNames:      hookNames,
      chartContext:   '',
      baseNames:      baseNames,
    };
    for (const sItem of items) {
      cpp += _itemDispatchBranch(sItem, ctx, names);
    }
    for (const child of childSubs) {
      const cInfo = names.get(child);
      const childPrompt = _cppStr((child.subMenu.promptText || '').replace(/\n/g, ' ').trim() || (child.text || '').replace(/\n/g, ' ').trim());
      cpp += '  } else if (' + _subMenuAccessor(cInfo) + '.handleCmd(parser, cmd, pfodFirstArg, pfodLongRtn)) { // sub-menu -- \'' + childPrompt + '\'\n';
      cpp += '    return true;\n';
    }
    cpp += '  }\n';
    cpp += '  return false;\n';
    cpp += '}\n\n';

    // tickCharts -- own charts + delegate to every nested child. Only
    // generated when this subtree actually has a chart somewhere in it
    // (see _subtreeHasChart) -- matches the .h section's own gating above.
    if (_subtreeHasChart(subMenu)) {
      cpp += 'void ' + className + '::tickCharts(pfodParser &parser) {\n';
      for (const cItem of charts) {
        cpp += '  ' + _chartPrefix(cItem, baseNames) + '_sendData(parser);\n';
      }
      for (const child of childSubs) {
        if (!_subtreeHasChart(child.subMenu)) continue; // that child has no tickCharts() of its own
        const childPrompt = _cppStr((child.subMenu.promptText || '').replace(/\n/g, ' ').trim() || (child.text || '').replace(/\n/g, ' ').trim());
        cpp += '  ' + _subMenuAccessor(names.get(child)) + '.tickCharts(parser); // sub-menu -- \'' + childPrompt + '\'\n';
      }
      cpp += '}\n\n';
    }

    // tickPulses -- own pulse timers + delegate to every nested child.
    // A sub-menu has no loop of its own, so this cascades down from
    // pfodMainMenu::handle() the same way tickCharts does; only generated
    // where the subtree actually has a pulsed item (see _subtreeHasPulse)
    // -- matches the .h section's own gating above.
    if (_subtreeHasPulse(subMenu)) {
      cpp += 'void ' + className + '::tickPulses() {\n';
      for (const sItem of items) {
        if (!_itemHasPulse(sItem)) continue;
        const sPulseLabel = _cppStr((sItem.text || '').replace(/\n/g, ' ').trim() || sItem.type);
        cpp += '  ' + _cmdVarName(sItem, baseNames) + '_checkPulse(); // \'' + sPulseLabel + '\'\n';
      }
      for (const child of childSubs) {
        if (!_subtreeHasPulse(child.subMenu)) continue; // that child has no tickPulses() of its own
        const childPrompt = _cppStr((child.subMenu.promptText || '').replace(/\n/g, ' ').trim() || (child.text || '').replace(/\n/g, ' ').trim());
        cpp += '  ' + _subMenuAccessor(names.get(child)) + '.tickPulses(); // sub-menu pulse timers -- \'' + childPrompt + '\'\n';
      }
      cpp += '}\n\n';
    }

    // Per-chart sendData methods.
    for (const cItem of charts) {
      cpp += _chartSendDataMethod(cItem, className, hookNames.get(cItem), baseNames);
    }

    // Pulse-timer helpers -- return the output to its rest level once the
    // pulse length has elapsed.  Same shape as _generateCpp's own.
    for (const sItem of items) {
      if (!_itemHasPulse(sItem)) continue;
      const cmdVar    = _cmdVarName(sItem, baseNames);
      const intVar    = _intVarName(sItem, baseNames);
      const returnVal = sItem.pulse === 'low' ? 1 : 0;
      const returnLvl = returnVal ? 'HIGH' : 'LOW';
      cpp += 'static void ' + cmdVar + '_checkPulse() {\n';
      cpp += '  if (' + cmdVar + '_pulseRunning && ((millis() - ' + cmdVar + '_pulseStartTime) > ' + cmdVar + '_PULSE_LENGTH)) {\n';
      cpp += '    ' + cmdVar + '_pulseRunning = false; // timer finished\n';
      cpp += '    ' + intVar + ' = ' + returnVal + ';  // return output to ' + returnLvl + '\n';
      if (sItem.pin && sItem.pin.name) {
        cpp += '    ' + _pinWriteFn(sItem.pin.type) + '(' + _pinConstName(sItem, baseNames) + ',' + intVar + '); // update output pin\n';
      }
      cpp += '  }\n';
      cpp += '}\n\n';
    }

    if (_needsSwap01(items)) {
      cpp += 'static int swap01(int in) {\n';
      cpp += '  return (in==0)?1:0;\n';
      cpp += '}\n\n';
    }

    return { className, varName, h, cpp, childFiles };
  }

  // ── Download trigger ────────────────────────────────────────────
  // ZIP writer + browser-download mechanics live in zipBuilder.js,
  // shared with generateCcode.js.

  /// Build the sketch zip and hand it to the browser.
  ///
  /// Returns what to say about it rather than saying it: a dwg that is
  /// referenced but not loaded used to raise a native alert(), which
  /// browser automation cannot dismiss — it would stop a scripted run dead
  /// over a warning, after the sketch had already been written. The caller
  /// puts this on the editMenu status label instead (editMenu.js's
  /// statusUpdate).
  ///
  /// @param {DesignerState} state
  /// @param {string|null} [downloadWarning] extra message for the zip
  ///        download popup (DesignerZipBuilder.triggerDownload). Only the
  ///        Dwg Designer passes one (dwgArduinoExport.js's connection
  ///        fallback); the menu's own send() passes nothing.
  /// @returns {{text: string, level: string}}
  function _triggerDownload(state, downloadWarning) {
    const name = state.name;
    // Filesystem/Arduino-safe form of the design name for every folder,
    // file, and the download's own zip name below — Arduino requires the
    // sketch folder and its .ino to match exactly, and neither may
    // contain spaces or punctuation. state.name itself is free text (the
    // design's own display name, unaffected — used as-is everywhere else,
    // e.g. inside the generated files' own comments/JSON `name` field).
    const fileName = _cppId(name) || 'Menu';
    const enc  = new TextEncoder();
    // "Non-Arduino CPP code": same generator output as every Arduino
    // family, but the sketch's top-level file is a main.cpp (see
    // variants/nonArduinoCpp/serial.tpl) instead of a .ino, plus the
    // pfodParser.h adapter and the static target_Stream.h/.cpp,
    // target_pfodClock.cpp and readme.txt from NON_ARDUINO_CPP_FILES below
    // so that unchanged output compiles against pfodParserCPP.
    const isNonArduinoCpp = state.board.family === 'nonArduinoCpp';
    // names is not read here any more — the design's own json bundle
    // below carries every linked dwg, built from the same collectAllDwgs
    // walk this one uses.
    const { files: dwgFiles, missing } = _generateDrawingFiles(state);

    const entries = [
      { path: fileName + '/' + (isNonArduinoCpp ? 'main.cpp' : fileName + '.ino'), data: enc.encode(_generateIno(state)) },
      { path: fileName + '/pfodMainMenu.h',     data: enc.encode(_generateH(state)) },
      { path: fileName + '/pfodMainMenu.cpp',   data: enc.encode(_generateCpp(state)) },
    ];
    if (isNonArduinoCpp) {
      entries.push({ path: fileName + '/pfodParser.h', data: enc.encode(_nonArduinoCppAdapterHeader(state)) });
      // Static files (no per-design substitution), built into
      // NON_ARDUINO_CPP_FILES by build_boards.js from the fixed set under
      // variants/nonArduinoCpp/ -- see designer/boards/shared/nonArduinoCppFiles.js.
      for (const [filename, content] of Object.entries(NON_ARDUINO_CPP_FILES)) {
        entries.push({ path: fileName + '/' + filename, data: enc.encode(content) });
      }
    }
    dwgFiles.forEach((f) => entries.push({ path: fileName + '/' + f.filename, data: enc.encode(f.content) }));

    // The design that produced this sketch, so it can be re-opened and
    // re-generated later — ONE artifact, exactly what Save Design would
    // have downloaded (saveToFile.js's buildBundle):
    //
    //     <name>/menujson/<name>.pfodMenu_json    no linked drawings
    //     <name>/menujson/<name>_menuJson.zip     one or more
    //
    // It used to be laid out flat here — the menu json and each dwg json
    // side by side in a `json/` directory — which was a third shape on top
    // of the two Save Design already produced, and the only one no loader
    // could read back in a single action. Now the sketch carries the same
    // file the user would have saved.
    //
    // The directory is `menujson/`, not `json/`: what is in it is the menu
    // design, and a sketch has other json-shaped things (board data, the
    // pfodWeb payload under data/) that this is not.
    const bundle = DesignerSaveToFile.buildBundle(state, fileName);
    entries.push({ path: fileName + '/menujson/' + bundle.name, data: bundle.bytes });

    // One SubMenu_<ident>.h/.cpp pair per sub-menu, any nesting depth —
    // _generateSubMenuFiles recurses into its own nested sub-menus and
    // returns their files via childFiles, already flattened.
    const submenuNames = _collectSubMenuNames(state, _collectBaseNames(state));
    const menu = state.getActiveMenu();
    const topLevelSubmenus = menu.items.filter(i => i.type === 'submenu' && i.subMenu);
    topLevelSubmenus.forEach((item) => {
      const gen = _generateSubMenuFiles(item, submenuNames, state);
      entries.push({ path: fileName + '/' + gen.className + '.h',   data: enc.encode(gen.h) });
      entries.push({ path: fileName + '/' + gen.className + '.cpp', data: enc.encode(gen.cpp) });
      gen.childFiles.forEach((f) => entries.push({ path: fileName + '/' + f.filename, data: enc.encode(f.content) }));
    });

    const zipBytes = DesignerZipBuilder.buildZip(entries);
    DesignerZipBuilder.triggerDownload(fileName + '.zip', zipBytes, downloadWarning);

    if (missing.length > 0) {
      return {
        text: 'Generated ' + fileName + '.zip\n' + missing.length +
              ' referenced dwg(s) are not loaded and are commented out in it:\n' +
              missing.join(', '),
        level: 'warn'
      };
    }
    return { text: 'Generated ' + fileName + '.zip', level: 'ok' };
  }

  // ── Dispatch handler ─────────────────────────────────────────────
  // Answers with a {;} carrying the outcome after triggering the browser
  // download.  A {;} updates the editMenu screen already showing without
  // pushing anything onto menuNavStack, so this stays a "fire and stay
  // here" action.  skipSave prevents the dispatch wrapper from persisting
  // the state on what is a read-only action.

  function send(rawCmd, state, depth) {
    if (!state.name) return { pfod: PFOD_EMPTY, skipSave: true };
    // "Minimal C Code" target generates plain C (DesignerGenerateCcode),
    // not an Arduino/C++ sketch — branch before touching any of the
    // C++-specific generators below.
    if (state.board.family === 'ccode') return DesignerGenerateCcode.send(rawCmd, state, depth);
    const status = _triggerDownload(state);
    return {
      pfod: DesignerEditMenu.statusUpdate(status.text, status.level),
      skipSave: true
    };
  }

  // pinConstName / chartPlotPinName are exposed so editMenuItem.js /
  // editChart.js can display the *exact* generated variable name in the
  // "no I/O pins defined" placeholder toggle (see PLACEHOLDER_PIN_NAME) --
  // duplicating the naming rule there would risk drifting out of sync
  // with what this file actually emits. Both take `state` because an
  // item that hasn't been through Generate Code yet has no codeVarNo,
  // so the preview has to compute a likely one -- see _previewBaseName,
  // which is careful never to assign/persist one just from being
  // previewed (only _collectBaseNames, i.e. actually generating code,
  // does that).
  // generateZip is exposed for the Dwg Designer's own "Generate Code -
  // Serial" (dwgArduinoExport.js's exportDwgAsZip), which wraps its drawing
  // in a one-item TransientDesignerState and generates it HERE, so both
  // Generate Code buttons emit the same pfodMainMenu/.ino code instead of
  // two generators drifting apart. Arduino/C++ path only — it bypasses
  // send()'s "Minimal C Code" branch, as the dwg export always has.
  // @param {DesignerState} state
  // @param {string|null} [downloadWarning] shown in the zip download popup
  // @returns {{text: string, level: string}} status, see _triggerDownload
  return Object.freeze({
    send,
    generateZip: _triggerDownload,
    pinConstName:    (item, state) => _previewBaseName(item, state) + '_pin',
    chartPlotPinName: (item, plotNum, state) => _previewBaseName(item, state) + '_plot_' + plotNum + '_pin',
  });
})();

// Self-register into the top-level designer dispatcher.
DesignerDispatch.add('l', DesignerGenerateCode.send);
