/*   
   redraw.js
 * (c)2025 Forward Computing and Control Pty. Ltd.
 * NSW Australia, www.forward.com.au
 * This code is not warranted to be fit for any purpose. You may only use it at your own risk.
 * This generated code may be freely used for both private and commercial use
 * provided this copyright is maintained.
 */

// Redraw module — canvas drawing operations, coordinate transforms, and drawing rendering.
// Owns its own DrawingManager (redrawDrawingManager) holding the live display state.
//
// Exports:    window.Redraw class, window.getActualFontSize(relativeFontSize) function,
//             window.pfodColorTagToHex(tag) function, window.PFOD_COLOR_NAME_TO_INDEX map,
//             window.getColorValue(index) function
// Depends on: DrawingManager (creates this.redrawDrawingManager internally),
//             displayTextUtils.js (generateItemDisplayText for label/value rendering)
// Called by:  pfodWeb.js constructor (new window.Redraw(canvas, ctx, dims) → this.redraw),
//             resizeAndDimensions.js (resizeCanvas, performRedraw),
//             requestQueue.js / drawingProcessing.js (performRedraw after each
//                                  response batch, via DrawingMerger.mergeAllDrawings),
//             pfodMenuParser.js / pfodButtonRenderer.js (getActualFontSize, pfodColorTagToHex)

// Convert relative fontSize to actual pixel size
// fontSize 0 → baseFontSize (≈2.832 in dwg-col-units); +1 → ×1.1225; -1 → ÷1.1225.
// +6 doubles size, -6 halves size.  relativeFontSize must be an integer.
function getActualFontSize(relativeFontSize) {
    // Matches Android pfodApp V2_ImageTextUpdate / V2_ImageValueUpdate exactly:
    //   each +6 step doubles size *linearly* (×2, ×4, ×6, ×8, ...) — not exponentially —
    //   and the sub-step lookup covers the fractional 0..5 portion within each doubling band.
    //
    // The base value `char20TextSize × DEFAULT_TEXT_COLS_WIDTH / 1024` (= 58 × 50 / 1024 ≈
    // 2.832) is Android's per-dwg-col font height, derived as paintTextSize ÷ pixels-per-col
    // from V2_ImageTextUpdate.java:178,186,215.  Algebraically the device's screen width
    // (x_cols) and the dwg's column count (imageCols) cancel out, so the value is constant
    // and produces text identical in size to Android relative to the dwg outline — no
    // matter the dwg dimensions or the canvas pixel size.
    const baseFontSize = 58 * 50 / 1024;
    const FONT_SIZES_PLUS = [1.0, 1.1225, 1.2599, 1.4142, 1.5874, 1.7818];

    const intFontSize = Math.round(relativeFontSize);
    const absSize = Math.abs(intFontSize);
    const multiple2 = Math.floor(absSize / 6);
    let relativeSize = FONT_SIZES_PLUS[absSize % 6];
    if (multiple2 > 0) {
        relativeSize *= 2 * multiple2;
    }
    if (intFontSize < 0) {
        relativeSize = 1.0 / relativeSize;
    }
    return baseFontSize * relativeSize;
}

// Import formatting utilities
// Note: printFloatDecimals and addFormattedValueToText are now in displayTextUtils.js

// Get appropriate black or white color based on background contrast
function getBlackWhite(color) {
    // Convert color to RGB values
    function getRGB(color) {
        // Handle hex colors - '#RRGGBB' (CSS form) or bare 'RRGGBB' (pfod wire form)
        if (typeof color === 'string' && (color.startsWith('#') || /^[0-9A-Fa-f]{6}$/.test(color))) {
            const hex = color.startsWith('#') ? color.slice(1) : color;
            const r = parseInt(hex.substr(0, 2), 16);
            const g = parseInt(hex.substr(2, 2), 16);
            const b = parseInt(hex.substr(4, 2), 16);
            return [r, g, b];
        }

        // Handle color numbers - convert to hex first, then to RGB using xtermColorToHex
        const hexColor = xtermColorToHex(color);
        const hex = hexColor.slice(1);
        const r = parseInt(hex.substr(0, 2), 16);
        const g = parseInt(hex.substr(2, 2), 16);
        const b = parseInt(hex.substr(4, 2), 16);
        return [r, g, b];
    }
    
    const [r, g, b] = getRGB(color);
    
    // Use the same algorithm as Java code: y = (299 * R + 587 * G + 114 * B) / 1000
    const y = (299 * r + 587 * g + 114 * b) / 1000;
    
    // If y >= 128, background is light, use black text. Otherwise use white text.
    return y >= 128 ? 0 : 15; // BLACK (0) : WHITE (15)
}

// Convert xterm 256 color index to RGB hex color
function xtermColorToHex(colorIndex) {
    if (typeof colorIndex !== 'number' || colorIndex > 255 || colorIndex < 0) {
        throw new Error(`[xtermColorToHex] invalid colorIndex: ${colorIndex} (must be number 0-255)`);
    }
    colorIndex = Math.floor(colorIndex);
    
    let r, g, b;
    
    if (colorIndex < 16) {
        // Standard colors (0-15)
        const standardColors = [
            [0, 0, 0],       // 0: Black
            [128, 0, 0],     // 1: Maroon
            [0, 128, 0],     // 2: Green
            [128, 128, 0],   // 3: Olive
            [0, 0, 128],     // 4: Navy
            [128, 0, 128],   // 5: Purple
            [0, 128, 128],   // 6: Teal
            [192, 192, 192], // 7: Silver
            [128, 128, 128], // 8: Grey
            [255, 0, 0],     // 9: Red
            [0, 255, 0],     // 10: Lime
            [255, 255, 0],   // 11: Yellow
            [0, 0, 255],     // 12: Blue
            [255, 0, 255],   // 13: Fuchsia
            [0, 255, 255],   // 14: Aqua
            [255, 255, 255]  // 15: White
        ];
        [r, g, b] = standardColors[colorIndex];
        
    } else if (colorIndex >= 16 && colorIndex <= 231) {
        // 216 color cube (16-231)
        const cubeIndex = colorIndex - 16;
        const cubeValues = [0, 95, 135, 175, 215, 255];
        
        const rIndex = Math.floor(cubeIndex / 36);
        const gIndex = Math.floor((cubeIndex % 36) / 6);
        const bIndex = cubeIndex % 6;
        
        r = cubeValues[rIndex];
        g = cubeValues[gIndex];
        b = cubeValues[bIndex];
        
    } else {
        // Grayscale ramp (232-255)
        const grayIndex = colorIndex - 232;
        const grayValue = 8 + grayIndex * 10;
        r = g = b = grayValue;
    }
    
    const toHex = (value) => {
        const hex = value.toString(16).toUpperCase();
        return hex.length === 1 ? '0' + hex : hex;
    };
    
    return '#' + toHex(r) + toHex(g) + toHex(b);
}

// pfod short colour names and their xterm palette indices (0-15).
// Used by pfodColorTagToHex() to resolve named colours from menu/drawing format codes.
const PFOD_COLOR_NAME_TO_INDEX = {
  'bk': 0, 'm': 1,  'g':  2,  'o':  3,
  'n':  4, 'p': 5,  't':  6,  's':  7,
  'gy': 8, 'r': 9,  'l':  10, 'y':  11,
  'bl': 12,'f': 13, 'a':  14, 'w':  15
};

/**
 * Resolve a pfod colour tag string to a CSS hex colour.
 * Handles:
 *   - Named colours: bk m g o n p t s gy r l y bl f a w
 *   - 6-char hex strings: RRGGBB
 *   - 256-palette numbers: 0-255 (via xtermColorToHex)
 * Returns null for unrecognised input. Exact match only, not trimmed --
 * e.g. " m" (a leading space) does NOT match "m".
 *
 * @param {string} s - colour string from inside a pfod <tag>, e.g. "bl", "FF0000", "12"
 * @returns {string|null} CSS hex colour or null
 */
function pfodColorTagToHex(s) {
  if (!s) return null;
  // NOT trimmed -- exact match only, same rule as every other tag check
  // (b/i/u, +N/-N): "< m>" (content " m", a leading space) must NOT match
  // "m", per explicit instruction. Trimming here was an inconsistency
  // against the rest of this file's own "exact shape or reject" rule.
  if (Object.prototype.hasOwnProperty.call(PFOD_COLOR_NAME_TO_INDEX, s)) {
    return xtermColorToHex(PFOD_COLOR_NAME_TO_INDEX[s]);
  }
  if (/^[0-9A-Fa-f]{6}$/.test(s)) return '#' + s.toUpperCase();
  // Anchored (^...$), matching the +N/-N tag checks elsewhere in this file --
  // bare parseInt(s, 10) only parses s's LEADING digits and silently ignores
  // anything after them (parseInt("10kWh)...") === 10, not NaN), so an
  // unrelated '<' accidentally left in plain display text, followed much
  // later by some unrelated '>', could get misread as a valid palette-colour
  // tag instead of being rejected as unrecognised -- confirmed on a real
  // device (BatterySolarMonitor's menuLabel.jpg, 2026-10-14): "<10kWh)"
  // followed later by an unrelated "<i>" tag's own '>' misparsed as colour
  // 10 (lime/green), silently recolouring the rest of the label and eating
  // the real <i> tag along with it.
  if (/^\d{1,3}$/.test(s)) {
    const n = parseInt(s, 10);
    if (n <= 255) return xtermColorToHex(n);
  }
  return null;
}

/**
 * THE single shared tag tokenizer — every pfod `<...>`-tag scanning loop in
 * this codebase calls this to find AND classify the next tag-shaped
 * candidate at or after position `i`. This is the one place that knows
 * what a valid pfod tag looks like; each caller's own loop just processes
 * the token this hands back — applying it (translating a `kind` it cares
 * about into real styling/state), or passing it through as plain text (a
 * `kind` it has no use for, or no `kind` at all because nothing matched) —
 * never re-deriving the recognition rules themselves (reworked 2026-10-14,
 * per explicit correction: "each of the consumers needs to know what a
 * valid token is. The tokenizer should do that. The consumers process the
 * valid tokens and emit either the plain text if that consumer does not
 * use/need that token or the translated token as appropriate").
 *
 * Returns `null` only when there's no tag-shaped candidate at all here —
 * caller should treat `<` as a literal character, advance by 1. Two
 * boundary defences gate this, the same for every caller (confirmed
 * necessary on a real device, BatterySolarMonitor's menuLabel.jpg, and by
 * a Designer cross-check finding — see pfod_tag_shapes.md's own
 * "Consistency cross-check"):
 *   1. Its closing `>` must be found WITHOUT crossing another `<` first —
 *      a genuine tag's content never contains a literal `<`.
 *   2. Its content must be no longer than the longest tag shape in the
 *      WHOLE pfod spec (9 chars — `"bg "` plus a 6-digit hex colour) —
 *      a real correctness bound, not just a style preference: without it,
 *      a stray `<` with no intervening `<` before a distant `>` could
 *      swallow a huge, unrelated span as "one candidate" — harmless for a
 *      caller that just shows an unmatched candidate literally in place,
 *      but `parsePfodMenuItem()`'s own loop (pfodMenuParser.js) DEFERS
 *      every candidate it doesn't resolve itself into `inlineFmtPrefix`,
 *      so an oversized candidate there could swallow real `~`/`` ` ``
 *      field delimiters that were never meant to be part of it, corrupting
 *      the rest of that item's parsing.
 *
 * Once a candidate is bounded, its content is classified into a `kind` —
 * `'bold'|'italic'|'underline'|'bw'|'fontSize'|'color'|'bg'` — the EXACT,
 * singular recognition logic for what each REAL pfod tag shape in
 * pfod_tag_shapes.md means, structurally the same whether the tag is an
 * opening or closing one (so e.g `shapeContent` `'b'` is classified
 * `'bold'` whether `content` is `"b"` or `"/b"` — a caller tracking an
 * open-tag stack, like `parsePfodInlineSegments()`, still separately
 * confirms a closing candidate's name is actually open before treating it
 * as a real close). `kind` is `null` when nothing matched — still a found,
 * bounded candidate (caller may still want to do something uniform with
 * "a tag-shaped span I don't translate", e.g. defer it or show it
 * literally), just not one with a translatable meaning.
 *
 * `value` carries whatever a `kind` needs to be applied without the
 * caller re-deriving it: the font-size delta (already signed) for
 * `'fontSize'`, the resolved hex for `'color'`/`'bg'`.
 *
 * `<bg colorCode>` only classifies as `'bg'` when `colorCode` itself
 * resolves to a real colour (`pfodColorTagToHex()`) and the tag isn't a
 * closing one (`<bg ...>` is never closed) — an invalid `<bg xyz>` gets
 * `kind: null`, same as any other unrecognised candidate; it's still a
 * tag-shaped candidate structurally, so a caller that defers everything
 * uniform (`parsePfodMenuItem()`) still defers it rather than treating it
 * specially as a failure.
 *
 * Markdown links (`[text](url)`) are NOT a `<...>` tag at all and this
 * function has no concept of them — they're pfodButtonRenderer.js's own,
 * label-only concern, handled entirely separately (see
 * pfodApplyMarkdownLinks() there), never routed through this tokenizer.
 *
 * @param {string} text
 * @param {number} i - index of the `<` to test
 * @returns {{end:number, content:string, isClosing:boolean, shapeContent:string,
 *            kind:(string|null), value:*}|null}
 *          end = index just past the tag's own `>`; content = raw text
 *          between `<` and `>`; shapeContent = content with a closing
 *          tag's leading `/` stripped; null if no tag-shaped candidate
 *          starts here at all.
 */
function pfodFindTag(text, i) {
  const MAX_TAG_CONTENT_LEN = 9; // "bg " + 6-digit hex -- the longest shape in the whole spec
  // A <bg X> tag may have extra spaces around its colour, e.g. "<bg  r >", as
  // pfodApp trims them (ColourCalcs.processColor), so it may exceed the length
  // limit; only that exact shape -- bg, spaces, a 1-6 char colour, spaces --
  // gets the extra room.
  const BG_TAG_SHAPE = /^bg\s+[0-9A-Za-z]{1,6}\s*$/;
  const close = text.indexOf('>', i + 1);
  const nextOpen = text.indexOf('<', i + 1);
  if (close === -1 || (nextOpen !== -1 && nextOpen < close)) return null;
  const content = text.substring(i + 1, close);
  if (content.length > MAX_TAG_CONTENT_LEN && !BG_TAG_SHAPE.test(content)) return null;
  const isClosing = content.startsWith('/');
  const shapeContent = isClosing ? content.substring(1) : content;

  let kind = null, value;
  if (shapeContent === 'b') {
    kind = 'bold';
  } else if (shapeContent === 'i') {
    kind = 'italic';
  } else if (shapeContent === 'u') {
    kind = 'underline';
  } else if (shapeContent === 'bw') {
    kind = 'bw';
  } else if (/^\+\d{1,3}$/.test(shapeContent)) {
    kind = 'fontSize';
    value = parseInt(shapeContent.substring(1), 10);
  } else if (/^-\d{1,3}$/.test(shapeContent)) {
    kind = 'fontSize';
    value = -parseInt(shapeContent.substring(1), 10);
  } else if (!isClosing && BG_TAG_SHAPE.test(shapeContent)) {
    // Spaces around the colour are trimmed, as pfodApp does.
    const hex = pfodColorTagToHex(shapeContent.substring(2).trim());
    if (hex !== null) { kind = 'bg'; value = hex; }
  } else {
    const hex = pfodColorTagToHex(shapeContent);
    if (hex !== null) { kind = 'color'; value = hex; }
  }
  return { end: close + 1, content, isClosing, shapeContent, kind, value };
}

// Convert color value to hex - supports integers (0-255) and RRGGBB hex strings
function convertColorToHex(color, backgroundColorNumber = null) {
    // Handle Black/White mode (color -1)
    if (color === -1 && backgroundColorNumber !== null) {
        const blackWhiteColor = getBlackWhite(backgroundColorNumber);
        return xtermColorToHex(blackWhiteColor);
    }

    // 6-char RRGGBB hex string (bare, no '#' — matches pfod <RRGGBB> tag format)
    if (typeof color === 'string' && /^[0-9A-Fa-f]{6}$/.test(color)) {
        return '#' + color.toUpperCase();
    }

    // Support both integer colors and string numbers
    if (typeof color === 'number') {
        if (color < 0 || color > 255) {
            throw new Error(`[convertColorToHex] color index out of range: ${color}`);
        }
        return xtermColorToHex(color);
    }
    if (typeof color === 'string' && !isNaN(color)) {
        const n = parseInt(color, 10);
        if (isNaN(n) || n < 0 || n > 255) {
            throw new Error(`[convertColorToHex] color string out of range: "${color}"`);
        }
        return xtermColorToHex(n);
    }
    throw new Error(`[convertColorToHex] unrecognised color value: ${color}`);
}

// Build a canvas font string from style flags and a pixel size.
function _buildCanvasFontStyle(bold, italic, sizePx) {
    let s = '';
    if (italic) s += 'italic ';
    if (bold)   s += 'bold ';
    return s + sizePx + 'px Roboto, Arial, sans-serif';
}

/**
 * Decode pfod escape sequences in a text segment.  Shared by every pfod-text
 * renderer (dwg canvas labels/values here in redraw.js, DOM-based buttons/
 * labels/prompts in pfodButtonRenderer.js's pfodSetFormattedText).  Defined
 * here because redraw.js loads before pfodButtonRenderer.js in the bundle.
 * &amp; is decoded last so &amp;lt; produces &lt; (literal) not < (tag opener).
 *
 * @param {string} str
 * @returns {string}
 */
function decodeEscapes(str) {
    if (!str || str.indexOf('&') === -1) return str;
    return str
        .replace(/&#96;/g,  '`')
        .replace(/&#123;/g, '{')
        .replace(/&#124;/g, '|')
        .replace(/&#125;/g, '}')
        .replace(/&#126;/g, '~')
        .replace(/&lt;/g,   '<')
        .replace(/&#92;/g,  '\\')
        .replace(/&amp;/g,  '&');
}

/**
 * THE single shared pfod inline-tag scanner — used by both this file's own
 * dwg-canvas-text drawing (directly) and pfodButtonRenderer.js's DOM
 * rendering (pfodSetFormattedText(), which calls this instead of keeping
 * its own separate copy — unified 2026-10-15, per explicit instruction:
 * "use the same tag recognition code for both and just handle the output
 * differently"). Recognition is identical either way; only what a CALLER
 * does with the returned segments differs (canvas draw calls here, DOM
 * spans/anchors there — see pfodSetFormattedText()'s own comment for its
 * own output step).
 *
 * Parses pfod inline format tags from text and returns a flat array of
 * styled segments. Segment shape:
 *   {text, bold, italic, underline, deltaSize, color}
 * Tags: <b> <i> <u> <bw> <+N> <-N> colour-name/hex/index tags; </tag> closes
 * matching open tag (and everything nested inside it). Unrecognised tags
 * (including <bg ...>) are left as literal text. Open tags auto-terminate
 * at end of string. Text within each segment has pfod escape sequences
 * (&#96; &#123; &#124; &#125; &#126; &lt; &#92; &amp;) decoded.
 *
 * Markdown links (`[text](url)`) are NOT a pfod tag and this function has
 * no concept of them at all — that's pfodButtonRenderer.js's own,
 * label-only concern (see its own pfodApplyMarkdownLinks()), applied as a
 * separate post-process on top of whatever DOM this function's segments
 * end up building there, never part of recognition here.
 *
 * @param {string} rawText
 * @param {{bold?:boolean, italic?:boolean, underline?:boolean}} [baseStyle]
 * @param {string} [contrastHex] - auto black/white colour for an inline <bw>
 *        tag, computed by the caller from ITS OWN notion of "background":
 *        a button/label's own background in pfodButtonRenderer.js, or a
 *        CANVAS's own background in redraw.js's dwg-text drawing methods
 *        (every canvas has one — pfodDwg_json-format.md §2's top-level
 *        `color` field, defaulting to Black when absent — unlike a dwg
 *        label/value ITEM, which has no backgroundColor field of its own;
 *        wired up 2026-10-15, per explicit correction. Both compute it via
 *        getBlackWhite()/xtermColorToHex(), the same pair
 *        convertColorToHex() already uses for a -1/BLACK_WHITE item colour).
 * @returns {{text:string, bold:boolean, italic:boolean, underline:boolean, deltaSize:number, color:string|null}[]}
 */
function parsePfodInlineSegments(rawText, baseStyle, contrastHex) {
    const base  = baseStyle || {};
    const stack = [];

    function currentStyle() {
        let bold = !!base.bold, italic = !!base.italic, underline = !!base.underline;
        let deltaSize = 0, color = null;
        for (const e of stack) {
            if (e.bold)                     bold       = true;
            if (e.italic)                   italic     = true;
            if (e.underline)                underline  = true;
            if (e.deltaSize !== undefined)  deltaSize += e.deltaSize;
            if (e.color      !== undefined) color      = e.color;
        }
        return { bold, italic, underline, deltaSize, color };
    }

    // Translates a token pfodFindTag() already found+classified into this
    // renderer's own style-delta shape, or null if this renderer has no use
    // for that `kind` (shown as literal text instead) -- this function
    // never re-derives what a tag's content MEANS, only what applying its
    // already-known `kind` should do to the running style.
    function parseTag(t) {
        if (t.kind === 'bold')      return { bold: true };
        if (t.kind === 'italic')   return { italic: true };
        if (t.kind === 'underline') return { underline: true };
        // Every canvas has a background colour (pfodDwg_json-format.md §2,
        // defaulting to Black when absent), so <bw> is meaningful for dwg
        // text too, not just buttons/labels -- wired up 2026-10-15, per
        // explicit correction ("All canvases have a background color").
        // Guarded on contrastHex actually being passed -- a caller that
        // doesn't have one falls through to "unrecognised", never guessing
        // a colour.
        if (t.kind === 'bw') return contrastHex ? { color: contrastHex } : null;
        if (t.kind === 'fontSize') return { deltaSize: t.value };
        if (t.kind === 'color') return { color: t.value };
        return null; // kind === 'bg' (never valid inline styling) or null (unrecognised)
    }

    const segs = [];
    let i = 0, segStart = 0;

    // Finding AND classifying a candidate (is there a tag-shaped span here,
    // and if so what kind of tag is it) is pfodFindTag()'s job -- shared
    // with every other pfod tag-scanning loop in this codebase. Deciding
    // whether this renderer actually APPLIES that kind is entirely this
    // loop's own job: parseTag() below translates a kind it uses into a
    // style delta (returning null for a kind it doesn't apply, e.g. 'bg',
    // or no kind at all); the stack search just below does the equivalent
    // for a closing tag. Either way, once pfodFindTag() finds a bounded
    // candidate, scanning always resumes at m.end -- applied or not, its
    // whole span is already fully accounted for (as styling, or as literal
    // text).
    while (i < rawText.length) {
        if (rawText[i] !== '<') { i++; continue; }
        const m = pfodFindTag(rawText, i);
        if (m === null) { i++; continue; }

        if (m.isClosing) {
            // Closing tag: find the innermost matching open tag (by name)
            // and pop it plus everything after it. Nothing is ever pushed
            // onto the stack under a name parseTag() wouldn't also apply
            // (see below), so a name match here IS a real close.
            const name = m.shapeContent;
            let found = -1;
            for (let j = stack.length - 1; j >= 0; j--) {
                if (stack[j].tag === name) { found = j; break; }
            }
            if (found !== -1) {
                const txt = decodeEscapes(rawText.substring(segStart, i));
                if (txt) segs.push(Object.assign({ text: txt }, currentStyle()));
                segStart = m.end;
                stack.splice(found);
            }
            // no matching open tag: leave the closing tag text in the current literal segment
        } else {
            const parsed = parseTag(m);
            if (parsed !== null) {
                const txt = decodeEscapes(rawText.substring(segStart, i));
                if (txt) segs.push(Object.assign({ text: txt }, currentStyle()));
                segStart = m.end;
                parsed.tag = m.shapeContent;
                stack.push(parsed);
            }
            // not applied (unrecognised, or a kind this renderer doesn't
            // use, e.g. <bg ...>): leave it in the current literal segment
        }
        i = m.end;
    }

    const tail = decodeEscapes(rawText.substring(segStart));
    if (tail) segs.push(Object.assign({ text: tail }, currentStyle()));
    return segs;
}

// Split a flat array of segments (which may contain '\n' in their text) into
// an array of lines, each line being an array of segments with no '\n'.
function _splitSegmentsToLines(segments) {
    const lines = [[]];
    for (const seg of segments) {
        const parts = seg.text.split('\n');
        for (let p = 0; p < parts.length; p++) {
            if (p > 0) lines.push([]);
            if (parts[p]) lines[lines.length - 1].push(Object.assign({}, seg, { text: parts[p] }));
        }
    }
    return lines;
}

class Redraw {
    constructor(initialDimensions = null) {
        // canvas and ctx are set transiently by _withMenuCanvas during per-item rendering

        // Local drawing manager for redraw operations
        this.redrawDrawingManager = new window.DrawingManager();

        // Original data holder - stores pristine copy for restoration
        this.originalDataManager = new window.DrawingManager();

        // Drawing state
        this.currentBackgroundColor = 0; // Store current drawing background color for Black/White mode

        // Canvas caching for optimization
        this.cachedCanvasWidth = 0;
        this.cachedCanvasHeight = 0;
        this.hasCompletedFirstDraw = false;

        // Per-item canvases for menu-mode: drawingName → {canvas, ctx}
        this._menuCanvases = {};

        // Track last dimensions for resize optimization
        // Initialize from loaded dimensions if provided
        if (initialDimensions) {
            this.lastWindowWidth = initialDimensions.windowWidth;
            this.lastWindowHeight = initialDimensions.windowHeight;
            console.log(`[REDRAW] Initialized with dimensions: window=${this.lastWindowWidth}x${this.lastWindowHeight}`);
        } else {
            this.lastWindowWidth = null;
            this.lastWindowHeight = null;
        }
    }

    // Redraw uses its own local data - no external configuration needed

    // Get global display transform for merged canvas
    getGlobalTransform() {
        if (!this.redrawDrawingManager.globalTransform) {
            throw new Error('[REDRAW] getGlobalTransform: globalTransform not set on redrawDrawingManager');
        }
        return this.redrawDrawingManager.globalTransform;
    }

    // Set global display transform for merged canvas
    setGlobalTransform(transform) {
        this.redrawDrawingManager.globalTransform = { ...transform };
    }

    // (Removed: getCurrentDrawingName — no privileged "current" drawing.
    // Callers needing a per-canvas drawing name should reference the
    // menu item's loadCmd directly via pfodMenuDisplay.)

    // Create backup of current merged-collections data for touchAction
    // restoration.  Each backup is keyed to a single menuDwg (set by the
    // proxy override in pfodWebMouse.setupMenuCanvasListeners) and snapshots
    // ONLY that menuDwg's allXXX[name] entries — the per-drawing raw
    // collections aren't modified by touchActions, so they don't need
    // capturing.
    //
    // Restore happens on response receipt (not on touch-up); the backup
    // persists across the network round-trip until the response handler
    // restores allXXX[drawingName] to the snapshot then re-merges.
    //
    // This base implementation returns empty placeholders for the five
    // allXXX maps; the proxy override fills them with the touched
    // drawing's data.
    makeBackup() {
        if (!this.redrawDrawingManager) {
            console.info(`[TOUCH_ACTION] this.redrawDrawingManager is undefined - cannot create backup!`);
            return null;
        }
        // No drawingName field — the menuDwg loadCmd is recovered from the
        // request cmd in the response handler (via _resolveLoadCmdFromRequest)
        // and from this._menuDrawingName / drawingName-parameter inside
        // pfodWebMouse handlers.
        return {
            allTouchZonesByCmd:        {},
            allTouchActionsByCmd:      {},
            allTouchActionInputsByCmd: {},
            allUnindexedItems:         {},
            allIndexedItemsByNumber:   {}
        };
    }


    // Public interface for touch action redraws with pseudo response merging
    redrawForTouchAction(pseudoResponse) {
        console.log(`[REDRAW] TouchAction redraw - processing pseudo response and merging`);
        console.log(`[REDRAW] TouchAction merging pseudo response with ${pseudoResponse.items.length} items`);

        // Process the pseudo response directly on current redrawDrawingManager
        if (window.drawingViewer && window.drawingViewer.drawingDataProcessor) {
            window.drawingViewer.drawingDataProcessor.processDrawingData(pseudoResponse, this.redrawDrawingManager, null, 'touchAction');
        }

        // Use DrawingMerger to merge all drawings including the pseudo updates
        const drawingMerger = new window.DrawingMerger(this.redrawDrawingManager);
        drawingMerger.mergeAllDrawings();

        // Trigger redraw with updated data
        this.performRedraw();
    }

    // Public interface for normal redraws
//    redrawForNormal() {
//        console.log(`[REDRAW] Normal redraw - restoring original data`);

//        // Restore original data before redrawing
//        this.restoreFromOriginalData();
//    }

    // Direct redraw with working copy — used by touchActions to avoid extra
    // processing.  drawingName names the menuItemDwg whose per-item canvas
    // should receive the render; it is the loadCmd of the menu's drawing item.
    redrawWithWorkingCopy(workingCopy, drawingName) {
        if (!drawingName) {
            throw new Error('[REDRAW] redrawWithWorkingCopy: drawingName is required (the menu item loadCmd to render into)');
        }
        console.log(`[REDRAW] Direct redraw with working copy - avoiding extra processing`);
        console.log(`[REDRAW] Working copy data: unindexed=${workingCopy.allUnindexedItems.length}, indexed=${Object.keys(workingCopy.allIndexedItemsByNumber).length}, touchZones=${Object.keys(workingCopy.allTouchZonesByCmd).length}`);

        const drawingData = this.redrawDrawingManager.drawingsData[drawingName];
        if (!drawingData) throw new Error(`[REDRAW] redrawWithWorkingCopy: no drawing data for "${drawingName}"`);
        const backgroundColor = drawingData.data.color;
        console.log(`[REDRAW] Using background color: ${backgroundColor} for drawing: ${drawingName}`);

        // Route to the correct per-item canvas
        console.log(`[REDRAW] Calling redrawCanvasImpl with working copy data`);
        this._withMenuCanvas(drawingName, () => {
            this.redrawCanvasImpl(workingCopy.allUnindexedItems, workingCopy.allIndexedItemsByNumber, workingCopy.allTouchZonesByCmd, backgroundColor);
        });
        console.log(`[REDRAW] redrawCanvasImpl completed`);
    }

    /**
     * Redraw in a specific body-class mode (e.g. 'menu-mode').
     *
     * Operates on the fully-merged menuDwg keyed by `drawingName`:
     * the per-menuDwg merged collections produced by
     * DrawingMerger.mergeAllDrawings() and stored on the live
     * DrawingManager as
     *     dm.allUnindexedItems[drawingName]
     *     dm.allIndexedItemsByNumber[drawingName]
     *     dm.allTouchZonesByCmd[drawingName]
     * Each menu canvas owns one menuDwg root; every `insertDwg` child
     * (e.g. c1 -> c2, c3) has been recursively expanded into that root's
     * merged tree with composed transforms, so the renderer never sees
     * a raw `insertDwg` item.
     * @param {string} mode - Expected body class
     * @param {string} drawingName - menuItemDwg loadCmd whose per-item canvas
     *                               should receive the render. REQUIRED — a
     *                               menu has zero or more drawing items, no
     *                               privileged "main" drawing to fall back to.
     */
    performRedrawInMode(mode, drawingName) {
        if (!drawingName) {
            throw new Error(`[REDRAW] performRedrawInMode: drawingName is required (the menu item loadCmd to render). mode="${mode}"`);
        }
        if (document.body.className !== mode) {
            console.log(`[REDRAW] performRedrawInMode(${mode}) skipped - current mode: ${document.body.className}`);
            return;
        }
        const name = drawingName;
        const drawingData = this.redrawDrawingManager.drawingsData[name];
        // drawingData exists (registered by addInsertedDrawing) but .data is
        // still null until the device's drawing response actually arrives.
        // Show nothing while waiting — pfodMenuDisplay.handleMenuResize hides
        // the canvas entirely in this state.  Painting a default-sized blue
        // "Loading Drawing..." rectangle here used to cause a visible flash
        // before the actual dwg dimensions were known.
        if (!drawingData || !drawingData.data) {
            console.log(`[REDRAW] performRedrawInMode: no drawing data for "${name}" — skipping paint (canvas hidden)`);
            return;
        }
        const backgroundColor = drawingData.data.color;
        const logicalWidth = Math.min(Math.max(drawingData.data.x, 1), 255);
        const logicalHeight = Math.min(Math.max(drawingData.data.y, 1), 255);

        // Read the merged item set produced by DrawingMerger.mergeAllDrawings()
        // — this drawing's tree fully expanded (every `insertDwg` recursively
        // replaced by the target drawing's items with composed transforms),
        // so the renderer never sees a raw `insertDwg` and drawInsertDwg's
        // "Should not be drawing" warning never fires.
        // The raw per-drawing fallback is only used pre-merge, before the
        // merger has run.
        const dm = this.redrawDrawingManager;
        const hasMerged = dm.allUnindexedItems && dm.allUnindexedItems[name] !== undefined;
        const unindexed  = hasMerged ? dm.allUnindexedItems[name]       : (dm.unindexedItems[name]   || []);
        const indexed    = hasMerged ? dm.allIndexedItemsByNumber[name] : (dm.indexedItems[name]     || {});
        const touchZones = hasMerged ? dm.allTouchZonesByCmd[name]      : (dm.touchZonesByCmd[name]  || {});
        this._withMenuCanvas(name, () => {
            // Ensure scaleX/scaleY are set on the per-item canvas before rendering.
            // handleMenuResize sets them on resize events, but performRedraw
            // may fire before the first resize — set them here too.
            if (this.canvas.width > 0 && this.canvas.height > 0) {
                this.canvas.scaleX = this.canvas.width / logicalWidth;
                this.canvas.scaleY = this.canvas.height / logicalHeight;
            }
            this.redrawCanvasImpl(unindexed, indexed, touchZones, backgroundColor);
        });
    }

    performRedraw() {
        // In menu-mode, redraw every menu drawing into its own per-item canvas
        if (document.body.className === 'menu-mode') {
            for (const dwgName of this.redrawDrawingManager.drawings) {
                this.performRedrawInMode('menu-mode', dwgName);
            }
            return;
        }
        // No main canvas in other modes — nothing to redraw
    }

    // (Removed: canvas-mode `redrawCanvas(...)` method — canvas-mode no longer
    // exists.  Menu-mode rendering goes through performRedrawInMode(), which
    // reads the per-menuDwg merged collections populated by
    // DrawingMerger.mergeAllDrawings() on drawingManager.allXXX[name].)

    // Get current state for debugging
    getState() {
        return {
            hasCompletedFirstDraw: this.hasCompletedFirstDraw,
            registeredDrawings: [...this.redrawDrawingManager.drawings]
        };
    }

    /**
     * Register a per-item menu canvas so performRedrawInMode renders to it.
     * @param {string} drawingName
     * @param {HTMLCanvasElement} canvas
     * @param {CanvasRenderingContext2D} ctx
     */
    setMenuCanvas(drawingName, canvas, ctx) {
        this._menuCanvases[drawingName] = { canvas, ctx };
    }

    /** Remove all per-item menu canvas registrations. */
    clearMenuCanvases() {
        this._menuCanvases = {};
    }

    /**
     * Temporarily swap this.canvas/this.ctx to the per-item canvas for drawingName,
     * call fn(), then restore. Falls through to fn() unchanged if no entry exists.
     * @param {string} drawingName
     * @param {function} fn
     */
    _withMenuCanvas(drawingName, fn) {
        const entry = this._menuCanvases[drawingName];
        if (entry) {
            const savedCanvas = this.canvas;
            const savedCtx = this.ctx;
            this.canvas = entry.canvas;
            this.ctx = entry.ctx;
            fn();
            this.canvas = savedCanvas;
            this.ctx = savedCtx;
        }
        // If no per-item canvas registered for this drawing, skip rendering
    }

    // Main canvas redraw implementation
    redrawCanvasImpl(allUnindexedItems, allIndexedItemsByNumber, allTouchZonesByCmd, backgroundColor = 0) {
        console.log(`[REDRAW] Starting redraw for canvas, size=${this.canvas.width}x${this.canvas.height} at ${new Date().toISOString()}`);
        console.log(`[REDRAW_DEBUG] Redraw inputs - unindexed: ${allUnindexedItems.length}, indexed keys: [${Object.keys(allIndexedItemsByNumber).join(', ')}], touchZones: [${Object.keys(allTouchZonesByCmd).join(', ')}]`);
        
        // Check if canvas size has changed or this is the first draw
        const sizeChanged = !this.hasCompletedFirstDraw || this.cachedCanvasWidth !== this.canvas.width || this.cachedCanvasHeight !== this.canvas.height;
        
        console.log(`[REDRAW] Proceeding with redraw, using passed drawing data and merged items`);
        
        // Clear canvas - use cached dimensions after first draw if size hasn't changed
        const rawBackgroundColor = backgroundColor;
        this.currentBackgroundColor = rawBackgroundColor; // Store for Black/White color mode
        const backgroundColorHex = convertColorToHex(rawBackgroundColor);
        console.log(`[REDRAW] Setting canvas background color to: ${backgroundColorHex} (from raw: ${rawBackgroundColor})`);
        this.ctx.fillStyle = backgroundColorHex;
        this.ctx.strokeStyle = backgroundColorHex;
        this.ctx.lineWidth = 2; 
        if (this.hasCompletedFirstDraw && !sizeChanged) {
            // Use cached dimensions if they exist and size hasn't changed
            //this.drawRoundedRectangle(0, 0, this.cachedCanvasWidth, this.cachedCanvasHeight, 10, true);
            console.log(`[REDRAW] Using cached dimensions: ${this.cachedCanvasWidth}x${this.cachedCanvasHeight}`);
        } else {
            // Use current canvas dimensions and update cache
            this.cachedCanvasWidth = this.canvas.width;
            this.cachedCanvasHeight = this.canvas.height;
            this.hasCompletedFirstDraw = true;
            //this.drawRoundedRectangle(0, 0, this.cachedCanvasWidth, this.cachedCanvasHeight, 10, true);
            console.log(`[REDRAW] Canvas size changed or first draw - updated cached dimensions to ${this.cachedCanvasWidth}x${this.cachedCanvasHeight}`);
        }
        this.ctx.fillRect(0, 0, this.cachedCanvasWidth, this.cachedCanvasHeight);
//        this.ctx.strokeStyle = "#FFFFFF";
//        this.drawRoundedRectangle(0, 0, this.cachedCanvasWidth, this.cachedCanvasHeight, 20, false);
//        this.ctx.strokeStyle = "#000000";
//        this.drawRoundedRectangle(2, 2, this.cachedCanvasWidth-4, this.cachedCanvasHeight-4, 20, false);
        
        this.ctx.strokeStyle = backgroundColor;

        // Dwg Designer preview only: collect items that fall fully or partly
        // outside the top-level dwg (see _checkOffDwg) so a warning can be drawn
        // over the preview once everything else is drawn.  null on every real
        // connection (http/serial/ble/replay) and in the menu Designer, so
        // nothing is checked or drawn there.
        this._offDwgReports = (window.drawingViewer.connectionManager.protocol === 'dwgDesigner') ? [] : null;

        console.log(`[REDRAW] Drawing ${allUnindexedItems.length} merged unindexed items`);
        
        // Debug: log each unindexed item
        for (let i = 0; i < allUnindexedItems.length; i++) {
            const item = allUnindexedItems[i];
            console.log(`[REDRAW] DEBUG: Unindexed item ${i}: type=${item.type}, drawingName=${item.drawingName || 'none'}, transform=(${item.transform.x},${item.transform.y}), scale=${item.transform.scale}`);
        }
        
        // Handle case where no items to draw
        if (allUnindexedItems.length === 0) {
            console.log(`[REDRAW] No unindexed items to draw.`);
        }
        
        // Draw all merged unindexed items in order
        allUnindexedItems.forEach((item, index) => {
            const drawingSource = item.parentDrawingName || 'unknown';
            console.log(`[REDRAW] Drawing unindexed item ${index} of type ${item.type} from ${drawingSource} with color ${item.color}`);
            if (item.transform) {
                console.log(`[REDRAW] Item transform: x=${item.transform.x}, y=${item.transform.y}, scale=${item.transform.scale}`);
            } else {
                console.log(`[REDRAW] Item has no transform!`);
            }
            this.drawItem(item);
        });

        // Draw all indexed items in order of their indices
        const sortedIndices = Object.keys(allIndexedItemsByNumber)
            .map(idx => parseInt(idx))
            .filter(idx => !isNaN(idx))
            .sort((a, b) => a - b);

        console.log(`[REDRAW] Drawing items with ${sortedIndices.length} different indices`);
        sortedIndices.forEach(idx => {
            const itemWithIndex = allIndexedItemsByNumber[idx];
            const drawingSource = itemWithIndex.parentDrawingName || 'unknown';
            console.log(`[REDRAW] Drawing indexed item ${idx} of type ${itemWithIndex.type} from ${drawingSource}`);
            console.log(`[REDRAW_INDEXED_DEBUG] Item ${idx} full data:`, JSON.stringify(itemWithIndex, null, 2));
            if (itemWithIndex.transform) {
                console.log(`[REDRAW] Indexed item transform: x=${itemWithIndex.transform.x}, y=${itemWithIndex.transform.y}, scale=${itemWithIndex.transform.scale}`);
            } else {
                console.log(`[REDRAW] Indexed item has no transform!`);
            }
            this.drawItem(itemWithIndex);
        });

        Object.keys(allTouchZonesByCmd).forEach(cmd => {
            const touchZone = allTouchZonesByCmd[cmd];
            const drawingSource = touchZone.parentDrawingName || 'unknown';
            console.log(`[REDRAW] Drawing touchZone item ${cmd} from ${drawingSource}`);
            if (touchZone.transform) {
                console.log(`[REDRAW] TouchZone transform: x=${touchZone.transform.x}, y=${touchZone.transform.y}, scale=${touchZone.transform.scale}`);
            } else {
                console.log(`[REDRAW] TouchZone item has no transform!`);
            }
            this.drawItem(touchZone);
        });

        // Off-dwg warnings go last, after every unindexed item, indexed item
        // and touchZone, so they are on top of everything, as an item with
        // a very large index would be.
        if (this._offDwgReports) {
            this._drawOffDwgMessages(this._offDwgReports);
        }
        this._offDwgReports = null;

        console.log(`[REDRAW] Canvas redraw completed at ${new Date().toISOString()}`);
        console.log(`[REDRAW] Final item counts: ${allUnindexedItems.length} unindexed, ${sortedIndices.length} different indices`);
    }


    // Draw a single item implementation
    drawItem(itemToDraw) {
        if (!itemToDraw || !itemToDraw.type) {
            console.error('Invalid item with missing or undefined type:', itemToDraw);
            return;
        }
        const item = {...itemToDraw};
        // protect transform
        const itemTransform = {...itemToDraw.transform};
        item.transform = itemTransform;
        const itemClipRegion = {...itemToDraw.clipRegion};
        item.clipRegion = itemClipRegion;

        try {
            console.log(`[DRAWING] Drawing item of type: ${item.type}`, JSON.stringify(item));
            
            // Check if item is visible
            if (item.visible === false) {
                console.log(`Skipping draw for invisible item of type: ${item.type}, idx: ${item.idx || 'none'}, cmd: ${item.cmd || 'none'}`);
                return;
            }
            
            // Skip items that should have been processed in pfodWeb.js
            if (item.type === 'hide' || item.type === 'unhide' || item.type == 'push' || item.type == 'pop' || item.type == 'erase') {
                console.warn(`WARNING: ${item.type} item should be processed in pfodWeb.js and not passed to drawing layer!`);
                return;
            }

            // Save canvas state (including clipping)
            this.ctx.save();
            // Set by drawLabel / drawValue to the box their text was drawn in
            this._lastTextBox = null;
            
            // Apply clipping if clipRegion is provided and has valid properties
            if (item.clipRegion && typeof item.clipRegion.x === 'number' && typeof item.clipRegion.width === 'number') {
                // Use pre-calculated clip region
                console.log(`Using pre-calculated clip region: (${item.clipRegion.x}, ${item.clipRegion.y}, ${item.clipRegion.width}, ${item.clipRegion.height})`);
                
                // Convert logical coordinates to canvas pixel coordinates
                const scaledX = item.clipRegion.x * this.canvas.scaleX;
                const scaledY = item.clipRegion.y * this.canvas.scaleY;
                const scaledWidth = item.clipRegion.width * this.canvas.scaleX;
                const scaledHeight = item.clipRegion.height * this.canvas.scaleY;
                
                // Apply clipping rectangle
                this.ctx.beginPath();
                this.ctx.rect(Math.round(scaledX), Math.round(scaledY), Math.round(scaledWidth), Math.round(scaledHeight));
                this.ctx.clip();
                
                // Optionally draw the clip region for debugging
               // this.ctx.strokeStyle = 'rgba(0,255,0,0.3)'; // Use green for clip regions
               // this.ctx.strokeRect(Math.round(scaledX), Math.round(scaledY), Math.round(scaledWidth), Math.round(scaledHeight));
                
                console.log(`Applied pre-calculated clip region: (${scaledX}, ${scaledY}, ${scaledWidth}, ${scaledHeight})`);
            }
            
            // Set default color for drawing
            if (item.color === undefined) {
              item.color = -1;
            }
            const hexColor = convertColorToHex(item.color, this.currentBackgroundColor);
            this.ctx.fillStyle = hexColor;
            this.ctx.strokeStyle = hexColor;
            // Dispatch to specific drawing functions based on type
            switch (item.type.toLowerCase()) {
                case 'line':
                    this.drawLine(item);
                    break;
                case 'rectangle':
                    console.log('Drawing rectangle item with:', 
                        `xOffset: ${item.xOffset} yOffset: ${item.yOffset}`,
                        `xSize: ${item.xSize} ySize: ${item.ySize}`,
                        `centered: ${item.centered}`,
                        `style: ${item.style}`,
                        `corners: ${item.corners}`
                    );
                    this.drawRectangle(item);
                    break;
                case 'label':
                    console.log('Drawing label item with:',
                        `text: "${item.text}"`,
                        `xOffset: ${item.xOffset} yOffset: ${item.yOffset}`,
                        `xSize: ${item.xSize} ySize: ${item.ySize}`,
                        `fontSize: ${item.fontSize}`,
                        `align: ${item.align}`,
                        `bold: ${item.bold} italic: ${item.italic} underline: ${item.underline}`
                    );
                    this.drawLabel(item);
                    break;
                case 'value':
                    console.log('Drawing value item with:',
                        `text: "${item.text}"`,
                        `intValue: ${item.intValue}`,
                        `min: ${item.min} max: ${item.max}`,
                        `displayMin: ${item.displayMin} displayMax: ${item.displayMax}`,
                        `decimals: ${item.decimals} units: "${item.units}"`,
                        `xOffset: ${item.xOffset} yOffset: ${item.yOffset}`,
                        `fontSize: ${item.fontSize} align: ${item.align}`
                    );
                    this.drawValue(item);
                    break;
                case 'circle':
                    console.log('Drawing circle item with:',
                        `xOffset: ${item.xOffset} yOffset: ${item.yOffset}`,
                        `radius: ${item.radius}`,
                        `filled: ${item.filled}`
                    );
                    this.drawCircle(item);
                    break;
                case 'arc':
                    console.log('Drawing arc item with:',
                        `xOffset: ${item.xOffset} yOffset: ${item.yOffset}`,
                        `radius: ${item.radius}`,
                        `start: ${item.start}° angle: ${item.angle}°`,
                        `filled: ${item.filled}`
                    );
                    this.drawArc(item);
                    break;
                case 'touchzone':
                    console.log('Drawing touchZone item with:',
                        `cmd: ${item.cmd}`,
                        `xOffset: ${item.xOffset} yOffset: ${item.yOffset}`,
                        `xSize: ${item.xSize} ySize: ${item.ySize}`,
                        `centered: ${item.centered}`,
                        `filter: ${item.filter}`,
                        `idx: ${item.idx}`
                    );
                    this.drawTouchZone(item);
                    break;
                case 'insertdwg':
                    // Draw the inserted drawing directly as a rectangle with background color
                    console.log(`Drawing insertdwg item: ${item.drawingName}`);
                    this.drawInsertDwg(item);
                    break;
                case 'index':
                    // Index type is a placeholder that doesn't draw anything
                    console.log(`Skipping draw for index item with idx=${item.idx} - this is a placeholder that maintains transform/clipping data only`);
                    break;
                default:
                    console.error(`ERROR: Unknown item type: ${item.type} - not supported by drawing layer!`);
            }

            // Dwg Designer preview only (see redrawCanvasImpl).  Checked AFTER
            // drawing so a label/value's measured text box (_lastTextBox) is known.
            if (this._offDwgReports) {
                this._checkOffDwg(item);
            }
        } catch (error) {
            console.error(`Error drawing item of type ${item.type}:`, error);
        }
        
        // Restore canvas state (also removes clipping)
        this.ctx.restore();
    }

    //========== off-dwg warnings (Dwg Designer preview only) ==========

    // _offDwgBounds(item)
    // The area an item covers, in dwg units after its transform (pushZero /
    // insertDwg) — the same units as item.clipRegion.  Mirrors the geometry
    // of the matching draw function.
    // @param {object} item — a merged item as passed to drawItem (has transform)
    // Called after the item is drawn, so a label/value's box is the one
    // drawLabel / drawValue just measured (this._lastTextBox).
    // @returns {{minX:number,minY:number,maxX:number,maxY:number}|null}
    //   null for items that cover no area of their own (index placeholders,
    //   insertDwg).
    // Note: an arc is given its whole circle's box, so an arc whose sweep is
    // off the dwg but whose circle overlaps it reports as partly outside.
    _offDwgBounds(item) {
        const t = item.transform;
        const type = item.type.toLowerCase();
        const xOffset = parseFloat(item.xOffset || 0);
        const yOffset = parseFloat(item.yOffset || 0);
        if (type === 'line') {
            const x1 = t.x + xOffset * t.scale;
            const y1 = t.y + yOffset * t.scale;
            const x2 = x1 + parseFloat(item.xSize || 0) * t.scale;
            const y2 = y1 + parseFloat(item.ySize || 0) * t.scale;
            return { minX: Math.min(x1, x2), minY: Math.min(y1, y2), maxX: Math.max(x1, x2), maxY: Math.max(y1, y2) };
        }
        if (type === 'rectangle' || type === 'touchzone') {
            // Same placement as drawRectangle / drawTouchZone
            const xs = parseFloat(item.xSize) * t.scale;
            const ys = parseFloat(item.ySize) * t.scale;
            const centered = item.centered === 'true' || item.centered === true;
            const w = Math.abs(xs);
            const h = Math.abs(ys);
            const startX = centered ? xOffset * t.scale + Math.min(xs, 0) - w / 2 : xOffset * t.scale + Math.min(xs, 0);
            const startY = centered ? yOffset * t.scale + Math.min(ys, 0) - h / 2 : yOffset * t.scale + Math.min(ys, 0);
            return { minX: t.x + startX, minY: t.y + startY, maxX: t.x + startX + w, maxY: t.y + startY + h };
        }
        if (type === 'circle' || type === 'arc') {
            // Negative radius drawn as 0, as in drawCircle / drawArc
            const r = Math.max(0, parseFloat(item.radius ?? 1)) * t.scale;
            const cx = t.x + xOffset * t.scale;
            const cy = t.y + yOffset * t.scale;
            return { minX: cx - r, minY: cy - r, maxX: cx + r, maxY: cy + r };
        }
        if (type === 'label' || type === 'value') {
            // Measured by drawLabel / drawValue as they drew it: the text's
            // full width (per its align) and its full height, centred on
            // its anchor, as drawn.
            return this._lastTextBox;
        }
        return null;
    }

    // _checkOffDwg(item)
    // Records the item in this._offDwgReports if it lies fully or partly
    // outside the top-level dwg's area, i.e. the whole canvas (0,0 to the
    // canvas size in dwg units).  An inserted dwg's own area is NOT used: an
    // item outside its inserted dwg but still on the canvas is not reported.
    // Only called from drawItem while this._offDwgReports is set (Dwg
    // Designer preview), so the connection's adapter is the Dwg Designer's
    // virtual device, which maps minted idx/cmd numbers back to the
    // idxName/cmdName the user gave them.
    // "Fully outside" includes an item that only touches the dwg's edge with
    // an extent of its own (e.g. a vertical line ending exactly on y=0, which
    // shows nothing); a zero-thickness line lying along the edge does not count.
    // @param {object} item — visible merged item about to be drawn
    _checkOffDwg(item) {
        const b = this._offDwgBounds(item);
        if (!b) return;
        // Top-level dwg area in dwg units (scaleX/scaleY are canvas pixels
        // per dwg unit, set from the top dwg's logical size)
        const c = { x: 0, y: 0 };
        const cx2 = this.canvas.width / this.canvas.scaleX;
        const cy2 = this.canvas.height / this.canvas.scaleY;
        const eps = 1e-6;
        const overlapW = Math.min(b.maxX, cx2) - Math.max(b.minX, c.x);
        const overlapH = Math.min(b.maxY, cy2) - Math.max(b.minY, c.y);
        const fully = overlapW < -eps || overlapH < -eps
            || (overlapW <= eps && (b.maxX - b.minX) > eps)
            || (overlapH <= eps && (b.maxY - b.minY) > eps);
        const partly = !fully && (b.minX < c.x - eps || b.minY < c.y - eps || b.maxX > cx2 + eps || b.maxY > cy2 + eps);
        if (!fully && !partly) return;

        // Named as in the designer: the idxName / cmdName, falling back to
        // the wire idx / cmd only if this cycle minted no name for it.
        const device = window.drawingViewer.connectionManager.adapter.device;
        const type = item.type.toLowerCase();
        // The message is drawn in three styled parts: item name (black bold),
        // idx:/cmd: reference (black), and what is wrong (red).
        let itemName;
        let ref = '';
        if (type === 'touchzone') {
            itemName = 'touchZone';
            ref = `cmd:${device.cmdNameFor(item.cmd) || item.cmd}`;
        } else {
            itemName = item.type;
            if (item.idx && item.idx !== 'null') {
                ref = `idx:${device.idxNameFor(item.idx) || item.idx}`;
            }
        }
        const what = fully ? 'outside dwg' : 'partly outside dwg';
        const segments = [{ text: itemName, color: '#000000', bold: true }];
        if (ref) segments.push({ text: ' ' + ref, color: '#000000', bold: false });
        segments.push({ text: ' ' + what, color: '#FF0000', bold: false });
        // Where the item leaves the dwg: the point of the dwg's area nearest
        // the item's centre.  The message is drawn there.
        const midX = (b.minX + b.maxX) / 2;
        const midY = (b.minY + b.maxY) / 2;
        const report = {
            segments: segments,
            x: Math.min(Math.max(midX, c.x), cx2),
            y: Math.min(Math.max(midY, c.y), cy2)
        };
        console.warn(`[OFF_DWG] ${segments.map(seg => seg.text).join('')}: item (${b.minX},${b.minY})..(${b.maxX},${b.maxY}), dwg area (${c.x},${c.y})..(${cx2},${cy2})`);
        this._offDwgReports.push(report);
    }

    // _drawOffDwgMessages(reports)
    // Draws each report's styled text segments in a white box near where its item leaves
    // the dwg, kept wholly on the canvas.  Boxes that would overlap an earlier
    // one are moved down (or up, when there is no room below) so all stay
    // readable.  Text is 18 CSS px whatever the canvas scaling.
    // @param {Array<{segments:Array<{text:string,color:string,bold:boolean}>,x:number,y:number}>} reports
    //        — x/y in dwg units
    _drawOffDwgMessages(reports) {
        if (reports.length === 0) return;
        const rect = this.canvas.getBoundingClientRect();
        const cssToCanvas = rect.width > 0 ? this.canvas.width / rect.width : 1;
        const fontPx = Math.round(18 * cssToCanvas);
        const pad = Math.round(4 * cssToCanvas);
        const boxH = fontPx + 2 * pad;
        const placed = [];
        const overlaps = (r) => placed.some(p => r.x < p.x + p.w && p.x < r.x + r.w && r.y < p.y + p.h && p.y < r.y + r.h);

        this.ctx.save();
        const fontFor = (seg) => `${seg.bold ? 'bold ' : ''}${fontPx}px sans-serif`;
        const segWidth = (seg) => { this.ctx.font = fontFor(seg); return this.ctx.measureText(seg.text).width; };
        this.ctx.textBaseline = 'top';
        this.ctx.textAlign = 'left';
        reports.forEach(report => {
            const boxW = Math.ceil(report.segments.reduce((w, seg) => w + segWidth(seg), 0)) + 2 * pad;
            const maxX = Math.max(0, this.canvas.width - boxW);
            const maxY = Math.max(0, this.canvas.height - boxH);
            const r = {
                x: Math.min(Math.max(Math.round(report.x * this.canvas.scaleX - boxW / 2), 0), maxX),
                y: Math.min(Math.max(Math.round(report.y * this.canvas.scaleY - boxH / 2), 0), maxY),
                w: boxW,
                h: boxH
            };
            let step = boxH + 1;
            for (let i = 0; i < placed.length * 2 + 2 && overlaps(r); i++) {
                if (r.y + step > maxY) step = -(boxH + 1); // no room below, go up
                r.y = Math.min(Math.max(r.y + step, 0), maxY);
            }
            placed.push(r);
            this.ctx.fillStyle = '#FFFFFF';
            this.ctx.fillRect(r.x, r.y, r.w, r.h);
            this.ctx.strokeStyle = '#FFFFFF';
            this.ctx.lineWidth = 1;
            this.ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
            let textX = r.x + pad;
            report.segments.forEach(seg => {
                this.ctx.font = fontFor(seg);
                this.ctx.fillStyle = seg.color;
                this.ctx.fillText(seg.text, textX, r.y + pad);
                textX += this.ctx.measureText(seg.text).width;
            });
        });
        this.ctx.restore();
    }

    //========== drawInsertDwg ==========
    // Draw an insertDwg item as a background rectangle
    drawInsertDwg(item) {
        console.error('drawInsertDwg called. Should not be drawing insertDwg:', JSON.stringify(item,null,2));
/**        
        if (!item || !item.drawingName) {
            console.error('Invalid insertDwg item or missing drawingName:', item);
            return;
        }
            
        // Get the transform for positioning
        const transform = item.transform || { x: 0, y: 0, scale: 1.0 };
        
        // Get drawing dimensions and color from DrawingManager
        let drawingWidth = 50;  // Default width
        let drawingHeight = 50; // Default height
        let backgroundColor = 7; // Default light gray (silver) for missing drawings
        
        const drawingData = this.redrawDrawingManager.drawingsData[item.drawingName];
        if (drawingData && drawingData.data) {
            // Use actual drawing data
            drawingWidth = drawingData.data.x || drawingWidth;
            drawingHeight = drawingData.data.y || drawingHeight;
            backgroundColor = drawingData.data.color || backgroundColor;
            
            console.log(`[DRAWING] insertDwg Using actual drawing data: ${drawingWidth}x${drawingHeight}, color: ${backgroundColor}`);
        } else {
            console.log(`[DRAWING] insertDwg '${item.drawingName}' not loaded - skipping drawing`);
            return; // Skip drawing insertDwg if not loaded
        }
**/
        /**
        // Use the drawing bounds if available
        if (item.drawingBounds) {
            drawingWidth = item.drawingBounds.width;
            drawingHeight = item.drawingBounds.height;
            
            // CRITICAL FIX: Apply the transform scale to the drawing bounds
            if (transform && transform.scale) {
                console.log(`Applying scale ${transform.scale} to drawing bounds`);
                drawingWidth *= transform.scale;
                drawingHeight *= transform.scale;
            }
            
            console.log(`[DRAWING] Using drawing bounds from item: ${drawingWidth}x${drawingHeight}`);
        }
        **/
        /**
        console.log(`[DRAWING] Using transform for insertDwg '${item.drawingName}': (${transform.x}, ${transform.y}, ${transform.scale})`);
        
        // Create a rectangle to represent the inserted drawing's background
        const rectItem = {
            xSize: drawingWidth,
            ySize: drawingHeight,
            xOffset: 0,
            yOffset: 0,
            color: backgroundColor,
            filled: 'true',
            centered: 'false',
            transform: transform,
            drawingBounds: item.drawingBounds,
        };
        
        // Store original colors
        const originalFill = this.ctx.fillStyle;
        const originalStroke = this.ctx.strokeStyle;
        
        // Set color for the inserted drawing background
        const hexBackgroundColor = convertColorToHex(backgroundColor);
        this.ctx.fillStyle = hexBackgroundColor;
        this.ctx.strokeStyle = hexBackgroundColor;
        
        // Draw the rectangle
        console.log(`[DRAWING] Drawing insertDwg background rectangle: ${drawingWidth}x${drawingHeight} at (${transform.x}, ${transform.y}), scale: ${transform.scale}`);
            
        this.drawRectangle(rectItem);
        
        // Restore original colors
        this.ctx.fillStyle = originalFill;
        this.ctx.strokeStyle = originalStroke;
        **/
    }

    // Draw a label
    drawLabel(item) {
        console.log('[DRAWING_LABEL] Drawing label - Raw item:', JSON.stringify(item));

        if (item.visible === false) {
            console.log('[DRAWING_LABEL] label not visible, skipping drawing');
            return;
        }

        const transform    = item.transform || { x: 0, y: 0, scale: 1.0 };
        const xOffset      = parseFloat(item.xOffset || 0);
        const yOffset      = parseFloat(item.yOffset || 0);
        const rawText      = addFormattedValueToText(item.text || '', item);
        const relFontSize  = parseInt(item.fontSize || 0);
        const align        = item.align || 'left';

        const actualX      = (xOffset * transform.scale) + transform.x;
        const actualY      = (yOffset * transform.scale) + transform.y;
        const canvasX      = actualX * this.canvas.scaleX;
        const canvasY      = actualY * this.canvas.scaleY;
        const canvasBaseFS = getActualFontSize(relFontSize) * transform.scale * this.canvas.scaleX;

        // Base item colour — used for segments that carry no inline colour tag.
        const isHexColor   = typeof item.color === 'string' && /^[0-9A-Fa-f]{6}$/.test(item.color);
        const itemColorIdx = (!isHexColor && item.color !== undefined) ? parseInt(item.color) : -1;
        const baseColor    = isHexColor
            ? '#' + item.color.toUpperCase()
            : (itemColorIdx >= 0 && itemColorIdx <= 255) ? xtermColorToHex(itemColorIdx) : this.ctx.fillStyle;

        console.log(`[DRAWING_LABEL] Drawing label at canvas coordinates (${canvasX}, ${canvasY}), fontSize: ${canvasBaseFS}`);

        const baseStyle = {
            bold:      item.bold      === 'true' || item.bold      === true,
            italic:    item.italic    === 'true' || item.italic    === true,
            underline: item.underline === 'true' || item.underline === true,
        };
        // Auto black/white for an inline <bw> tag, against THIS canvas's own
        // background (this.currentBackgroundColor -- every canvas has one,
        // see parsePfodInlineSegments()'s own @param comment) -- same
        // getBlackWhite() the -1/BLACK_WHITE item-colour default already uses.
        const contrastHex = xtermColorToHex(getBlackWhite(this.currentBackgroundColor));
        const lines = _splitSegmentsToLines(parsePfodInlineSegments(rawText, baseStyle, contrastHex));

        this.ctx.textBaseline = 'middle';

        // Per-line height = max segment font size; drives spacing and vertical centering.
        const lineHeights = lines.map(lineSegs =>
            lineSegs.length === 0
                ? canvasBaseFS
                : Math.max(...lineSegs.map(seg =>
                    getActualFontSize(relFontSize + (seg.deltaSize || 0)) * transform.scale * this.canvas.scaleX
                  ))
        );
        const totalHeight = lineHeights.reduce((s, h) => s + h, 0);
        let lineY = canvasY - totalHeight / 2 + lineHeights[0] / 2;
        // Horizontal extent of all lines, for the Dwg Designer off-dwg check
        let textMinX = canvasX;
        let textMaxX = canvasX;

        lines.forEach((lineSegs, li) => {
            // Measure each segment width (also sets ctx.font for later drawing).
            const measured = lineSegs.map(seg => {
                const segFS = getActualFontSize(relFontSize + (seg.deltaSize || 0))
                              * transform.scale * this.canvas.scaleX;
                const font  = _buildCanvasFontStyle(seg.bold, seg.italic, segFS);
                this.ctx.font = font;
                return { seg, font, segFS, w: this.ctx.measureText(seg.text).width };
            });

            const totalW = measured.reduce((s, m) => s + m.w, 0);
            let curX = align === 'center' ? canvasX - totalW / 2
                     : align === 'right'  ? canvasX - totalW
                     :                      canvasX;
            textMinX = Math.min(textMinX, curX);
            textMaxX = Math.max(textMaxX, curX + totalW);

            for (const { seg, font, segFS, w } of measured) {
                this.ctx.font      = font;
                this.ctx.fillStyle = seg.color || baseColor;
                this.ctx.fillText(seg.text, curX, lineY);
                if (seg.underline) {
                    const ulY = lineY + segFS / 2;
                    this.ctx.beginPath();
                    this.ctx.moveTo(curX, ulY);
                    this.ctx.lineTo(curX + w, ulY);
                    this.ctx.stroke();
                }
                curX += w;
            }
            if (li < lines.length - 1) {
                lineY += (lineHeights[li] + lineHeights[li + 1]) / 2;
            }
        });

        // The box the text was drawn in, in dwg units (see _offDwgBounds)
        this._lastTextBox = {
            minX: textMinX / this.canvas.scaleX,
            maxX: textMaxX / this.canvas.scaleX,
            minY: (canvasY - totalHeight / 2) / this.canvas.scaleY,
            maxY: (canvasY + totalHeight / 2) / this.canvas.scaleY
        };

        console.log(`[DRAWING_LABEL] Label drawn: "${rawText}" at (${canvasX}, ${canvasY})`);
    }

    // Draw a value
    drawValue(item) {
        console.log('[DRAWING_VALUE] Drawing value - Raw item:', JSON.stringify(item));

        // Check if value should be visible
        if (item.visible === false) {
            console.log('[DRAWING_VALUE] value not visible, skipping drawing');
            return;
        }

        const transform = item.transform || { x: 0, y: 0, scale: 1.0 };
        const xOffset = parseFloat(item.xOffset || 0);
        const yOffset = parseFloat(item.yOffset || 0);
        const textPrefix   = substituteUnsupportedUnitsGlyphs(item.text || '');
        const relFontSize  = parseInt(item.fontSize || 0);
        const align        = item.align || 'left';
        const intValue     = parseFloat(item.intValue   || 0);
        const max          = parseFloat(item.max        || 1);
        const min          = parseFloat(item.min        || 0);
        const displayMax   = parseFloat(item.displayMax || 1.0);
        const displayMin   = parseFloat(item.displayMin || 0.0);
        const decimals     = (item.decimals !== undefined && item.decimals !== null) ? parseInt(item.decimals) : 2;
        const units        = substituteUnsupportedUnitsGlyphs(item.units || '');

        let maxMin = max - min;
        if (maxMin === 0) maxMin = 1;
        const scaledValue  = (intValue - min) * (displayMax - displayMin) / maxMin + displayMin;
        const fmtValue     = printFloatDecimals(scaledValue, decimals);
        const displayText  = textPrefix + fmtValue + units;

        console.log(`[DRAWING_VALUE] Calculated scaled value: ${intValue} -> ${scaledValue} (${fmtValue}) -> "${displayText}"`);

        const actualX      = (xOffset * transform.scale) + transform.x;
        const actualY      = (yOffset * transform.scale) + transform.y;
        const canvasX      = actualX * this.canvas.scaleX;
        const canvasY      = actualY * this.canvas.scaleY;
        const canvasBaseFS = getActualFontSize(relFontSize) * transform.scale * this.canvas.scaleX;

        const isHexColor   = typeof item.color === 'string' && /^[0-9A-Fa-f]{6}$/.test(item.color);
        const itemColorIdx = (!isHexColor && item.color !== undefined) ? parseInt(item.color) : -1;
        const baseColor    = isHexColor
            ? '#' + item.color.toUpperCase()
            : (itemColorIdx >= 0 && itemColorIdx <= 255) ? xtermColorToHex(itemColorIdx) : this.ctx.fillStyle;

        console.log(`[DRAWING_VALUE] Drawing value at canvas coordinates (${canvasX}, ${canvasY}), fontSize: ${canvasBaseFS}`);

        const baseStyle = {
            bold:      item.bold      === 'true' || item.bold      === true,
            italic:    item.italic    === 'true' || item.italic    === true,
            underline: item.underline === 'true' || item.underline === true,
        };
        // Same contrastHex reasoning as the label-drawing method above.
        const contrastHex = xtermColorToHex(getBlackWhite(this.currentBackgroundColor));
        const lines = _splitSegmentsToLines(parsePfodInlineSegments(displayText, baseStyle, contrastHex));

        this.ctx.textBaseline = 'middle';

        // Per-line height = max segment font size; drives spacing and vertical centering.
        const lineHeights = lines.map(lineSegs =>
            lineSegs.length === 0
                ? canvasBaseFS
                : Math.max(...lineSegs.map(seg =>
                    getActualFontSize(relFontSize + (seg.deltaSize || 0)) * transform.scale * this.canvas.scaleX
                  ))
        );
        const totalHeight = lineHeights.reduce((s, h) => s + h, 0);
        let lineY = canvasY - totalHeight / 2 + lineHeights[0] / 2;
        // Horizontal extent of all lines, for the Dwg Designer off-dwg check
        let textMinX = canvasX;
        let textMaxX = canvasX;

        lines.forEach((lineSegs, li) => {
            const measured = lineSegs.map(seg => {
                const segFS = getActualFontSize(relFontSize + (seg.deltaSize || 0))
                              * transform.scale * this.canvas.scaleX;
                const font  = _buildCanvasFontStyle(seg.bold, seg.italic, segFS);
                this.ctx.font = font;
                return { seg, font, segFS, w: this.ctx.measureText(seg.text).width };
            });

            const totalW = measured.reduce((s, m) => s + m.w, 0);
            let curX = align === 'center' ? canvasX - totalW / 2
                     : align === 'right'  ? canvasX - totalW
                     :                      canvasX;
            textMinX = Math.min(textMinX, curX);
            textMaxX = Math.max(textMaxX, curX + totalW);

            for (const { seg, font, segFS, w } of measured) {
                this.ctx.font      = font;
                this.ctx.fillStyle = seg.color || baseColor;
                this.ctx.fillText(seg.text, curX, lineY);
                if (seg.underline) {
                    const ulY = lineY + segFS / 2;
                    this.ctx.beginPath();
                    this.ctx.moveTo(curX, ulY);
                    this.ctx.lineTo(curX + w, ulY);
                    this.ctx.stroke();
                }
                curX += w;
            }
            if (li < lines.length - 1) {
                lineY += (lineHeights[li] + lineHeights[li + 1]) / 2;
            }
        });

        // The box the text was drawn in, in dwg units (see _offDwgBounds)
        this._lastTextBox = {
            minX: textMinX / this.canvas.scaleX,
            maxX: textMaxX / this.canvas.scaleX,
            minY: (canvasY - totalHeight / 2) / this.canvas.scaleY,
            maxY: (canvasY + totalHeight / 2) / this.canvas.scaleY
        };

        console.log(`[DRAWING_VALUE] Value drawn: "${displayText}" at (${canvasX}, ${canvasY})`);
    }

    // Draw a line
    drawLine(item) {
        console.log('[DRAWING_LINE] Drawing line - Raw item:', JSON.stringify(item));

        // Check if touchZone should be visible
        if (item.visible === false) {
            console.log('[DRAWING_LINE] line not visible, skipping drawing');
            return;
        }
        // default for test-modules.html use only
        const transform = item.transform ? {...item.transform} : { x: 0, y: 0, scale: 1.0 };
        const x = parseFloat(item.xSize || 0);         // Vector X component
        const y = parseFloat(item.ySize || 0);         // Vector Y component
        const xOffset = parseFloat(item.xOffset || 0); // Starting X position
        const yOffset = parseFloat(item.yOffset || 0); // Starting Y position
        
        console.log(`[DRAWING_LINE] drawLine: original coords - offset(${xOffset},${yOffset}), vector(${x},${y})`);
        console.log(`[DRAWING_LINE] drawLine: using transform - x=${transform.x}, y=${transform.y}, scale=${transform.scale}`);
        
        // Use offsets and dimensions as-is since scaling is handled in merge step
        const transformedXOffset = xOffset*transform.scale;
        const transformedYOffset = yOffset*transform.scale;
        const transformedX = x*transform.scale;
        const transformedY = y*transform.scale;
        
        console.log(`[DRAWING_LINE] drawLine: after transform scale - offset(${transformedXOffset},${transformedYOffset}), vector(${transformedX},${transformedY})`);
                                  
        // Apply the translation component of the transform
        const translatedStartX = transform.x + transformedXOffset;
        const translatedStartY = transform.y + transformedYOffset;
        const translatedEndX = translatedStartX + transformedX;
        const translatedEndY = translatedStartY + transformedY;
        
        console.log(`drawLine: after transform translation - start(${translatedStartX},${translatedStartY}), end(${translatedEndX},${translatedEndY})`);
        
        // Apply canvas scaling to get actual pixel coordinates
        const scaledStartX = translatedStartX * this.canvas.scaleX;
        const scaledStartY = translatedStartY * this.canvas.scaleY;
        const scaledEndX = translatedEndX * this.canvas.scaleX;
        const scaledEndY = translatedEndY * this.canvas.scaleY;
        console.log(`[DRAWING_LINE] drawLine: after canvas scaling - start(${scaledStartX},${scaledStartY}), end(${scaledEndX},${scaledEndY})`);
         
        // Draw the line
        this.ctx.beginPath();
      //  this.ctx.lineWidth = 2;
        
        this.ctx.moveTo(Math.round(scaledStartX), Math.round(scaledStartY));
        this.ctx.lineTo(Math.round(scaledEndX), Math.round(scaledEndY));
        
        this.ctx.stroke();
        
        console.log(`[DRAWING_LINE] Drawing line from (${translatedStartX},${translatedStartY}) to (${translatedEndX},${translatedEndY})`);
    }
    
    // draw rounded rectangel
    drawRoundedRectangle(roundedX, roundedY, roundedWidth, roundedHeight, radius, filled = false) {
      // uses preset 
      //this.ctx.fillStyle = color;
      //this.ctx.strokeStyle = color;

                 // Create rounded rectangle path
                this.ctx.beginPath();
                
                // Top edge and top-right corner
                this.ctx.moveTo(roundedX + radius, roundedY);
                this.ctx.lineTo(roundedX + roundedWidth - radius, roundedY);
                this.ctx.arc(roundedX + roundedWidth - radius, roundedY + radius, radius, Math.PI * 1.5, 0, false);
                
                // Right edge and bottom-right corner
                this.ctx.lineTo(roundedX + roundedWidth, roundedY + roundedHeight - radius);
                this.ctx.arc(roundedX + roundedWidth - radius, roundedY + roundedHeight - radius, radius, 0, Math.PI * 0.5, false);
                
                // Bottom edge and bottom-left corner
                this.ctx.lineTo(roundedX + radius, roundedY + roundedHeight);
                this.ctx.arc(roundedX + radius, roundedY + roundedHeight - radius, radius, Math.PI * 0.5, Math.PI, false);
                
                // Left edge and top-left corner
                this.ctx.lineTo(roundedX, roundedY + radius);
                this.ctx.arc(roundedX + radius, roundedY + radius, radius, Math.PI, Math.PI * 1.5, false);
                
                this.ctx.closePath();
                
                if (filled) {
                    console.log(`[DRAWING_ROUNDED_RECTANGLE] Filling rounded rectangle at (${roundedX},${roundedY}) with size ${roundedWidth}x${roundedHeight}`);
                    this.ctx.fill();
                } else {
                    console.log(`[DRAWING_ROUNDED_RECTANGLE] Stroking rounded rectangle at (${roundedX},${roundedY}) with size ${roundedWidth}x${roundedHeight}`);
                    this.ctx.stroke();
                }
     }
     
    // Draw a rectangle
    drawRectangle(item) {
        console.log('[DRAWING_RECTANGLE] Drawing rectangle - Raw item:', JSON.stringify(item));
        
        try {
            
            // Get the transform from the item (or use default if not present)
            // default for test-modules.html use only
            const transform = item.transform ? {...item.transform} : { x: 0, y: 0, scale: 1.0 };
            console.log(`[DRAWING_RECTANGLE] drawRectangle: using transform - x=${transform.x}, y=${transform.y}, scale=${transform.scale}`);
            // Check if rectanglee should be visible
            if (item.visible === false) {
                console.log('[DRAWING_RECTANGLE] rectangle not visible, skipping drawing');
                return;
            }
            
            // Default offsets to 0 if not specified
            const xOffset = parseFloat(item.xOffset || 0);
            const yOffset = parseFloat(item.yOffset || 0);
            
            // Default sizes to 1 if not specified
            let xSize = parseFloat(item.xSize);
            let ySize = parseFloat(item.ySize);
            
            // Get the centered flag
            const centered = item.centered === 'true' || item.centered === true;
            
            console.log(`[DRAWING_RECTANGLE] Rectangle original properties: xOffset=${xOffset}, yOffset=${yOffset}, xSize=${xSize}, ySize=${ySize}, centered=${centered}`);
            
            const transformedXOffset = xOffset*transform.scale;
            const transformedYOffset = yOffset*transform.scale;
            const transformedXSize = xSize*transform.scale;
            const transformedYSize = ySize*transform.scale;
            
            console.log(`[DRAWING_RECTANGLE] Rectangle dimensions  xOffset=${transformedXOffset}, yOffset=${transformedYOffset}, xSize=${transformedXSize}, ySize=${transformedYSize}`);
            
            // Calculate the starting point (top-left) and dimensions based on rectangle properties
            let startX, startY, width, height;
            
            // Centered, as pfodApp draws it (V2_ImageBoxUpdate.addToImage): a
            // negative size first reflects the rectangle about its offset
            // (sortRect), then it is centred on that, so a negative size
            // reflects the positive-size rectangle about its left/top edge.
            // e.g. offset 50 size 20 -> 40..60, size -20 -> 20..40.
            if (centered) {
                width = Math.abs(transformedXSize);
                height = Math.abs(transformedYSize);
                startX = transformedXOffset + Math.min(transformedXSize, 0) - width / 2;
                startY = transformedYOffset + Math.min(transformedYSize, 0) - height / 2;
                console.log(`[DRAWING_RECTANGLE] Centered rectangle: Position set to (${startX},${startY}), size set to ${width}x${height}`);
            } else {
                // For non-centered rectangles, handle negative sizes
                if (transformedXSize >= 0) {
                    startX = transformedXOffset;
                    width = transformedXSize;
                } else {
                    // Negative width - draw rectangle left from offset
                    startX = transformedXOffset + transformedXSize; // Move start point left
                    width = Math.abs(transformedXSize);
                    console.log(`[DRAWING_RECTANGLE] Negative width: Position adjusted to x=${startX}, width=${width}`);
                }
                
                if (transformedYSize >= 0) {
                    startY = transformedYOffset;
                    height = transformedYSize;
                } else {
                    // Negative height - draw rectangle up from offset
                    startY = transformedYOffset + transformedYSize; // Move start point up
                    height = Math.abs(transformedYSize);
                    console.log(`[DRAWING_RECTANGLE] Negative height: Position adjusted to y=${startY}, height=${height}`);
                }
            }
            
            // Apply the translation component of the transform
            const translatedX = transform.x + startX;
            const translatedY = transform.y + startY;
            
            console.log(`[DRAWING_RECTANGLE] Rectangle after transform translation: x=${translatedX}, y=${translatedY}, width=${width}, height=${height}`);
            
            // Use the actual rectangle coordinates for drawing
            let visibleRect = {
                x: translatedX,
                y: translatedY,
                width: width,
                height: height
            };
            
            console.log(`[DRAWING_RECTANGLE] Rectangle drawing coordinates: (${visibleRect.x}, ${visibleRect.y}, ${visibleRect.width}, ${visibleRect.height})`);
            
            // Apply canvas scaling to the visible rectangle to get actual pixel coordinates
            const scaledX = visibleRect.x * this.canvas.scaleX;
            const scaledY = visibleRect.y * this.canvas.scaleY;
            const scaledWidth = visibleRect.width * this.canvas.scaleX;
            const scaledHeight = visibleRect.height * this.canvas.scaleY;
            
            console.log(`[DRAWING_RECTANGLE] Rectangle after canvas scaling: x=${scaledX}, y=${scaledY}, width=${scaledWidth}, height=${scaledHeight}`);
            
            // Round to whole pixels for sharp edges
            const roundedX = Math.round(scaledX);
            const roundedY = Math.round(scaledY);
            
            // Ensure width and height are at least 1 pixel
            const minPixelSize = 2; // Minimum size to ensure visibility
            const roundedWidth = Math.max(Math.round(scaledWidth), minPixelSize);
            const roundedHeight = Math.max(Math.round(scaledHeight), minPixelSize);
            
            console.log(`[DRAWING_RECTANGLE] Rectangle after rounding: x=${roundedX}, y=${roundedY}, width=${roundedWidth}, height=${roundedHeight}`);
            
            // Determine drawing style
            const filled = item.filled === 'true' || item.filled === true;
            console.log(`Rectangle filled: ${filled}`);
            
            // Handle rounded corners if specified
            const rounded = item.rounded === 'true' || item.rounded === true;
            console.log(`[DRAWING_RECTANGLE] Rectangle rounded: ${rounded}`);
            
            // Draw the rectangle
            if (rounded) {
                // Draw rounded rectangle
                const radius = Math.min(roundedWidth, roundedHeight) * 0.2;
                console.log(`[DRAWING_RECTANGLE] Using corner radius: ${radius}px`);
                this.drawRoundedRectangle(roundedX, roundedY, roundedWidth, roundedHeight,radius, filled);
                
            } else {
                // Draw regular rectangle
                if (filled) {
                    console.log(`[DRAWING_RECTANGLE] Filling rectangle at (${roundedX},${roundedY}) with size ${roundedWidth}x${roundedHeight}`);
                    this.ctx.fillRect(roundedX, roundedY, roundedWidth, roundedHeight);
                } else {
                    console.log(`[DRAWING_RECTANGLE] Stroking rectangle at (${roundedX},${roundedY}) with size ${roundedWidth}x${roundedHeight}`);
                    this.ctx.strokeRect(roundedX, roundedY, roundedWidth, roundedHeight);
                }
            }
            
            console.log('[DRAWING_RECTANGLE] Rectangle drawing completed');
        } catch (error) {
            console.error('[DRAWING_RECTANGLE] Error in drawRectangle:', error);
        }
    }

    // Draw a touch zone (for debugging/visualization)
    // Only drawn when window.SHOW_TOUCHZONES is true -- set from the ?touchZone(s)
    // or ?touchZone(s)Enlarged URL parameter / "Display Touchzone outlines in Dwgs" checkbox (pfodWeb.js,
    // pfodCommon.html), and forced on by the Designer's dwg editing previews.
    drawTouchZone(item) {
      if (!window.SHOW_TOUCHZONES) {
        return;
      }
      console.log('[DRAWING_TOUCHZONE] Drawing touchZone - Raw item:', JSON.stringify(item));
        
      const rect = this.canvas.getBoundingClientRect();
      let minTouch_mm = 9;
      let minPercent = 2/100;
      let colPixelsHalf9mm = (96 * minTouch_mm) / (2 * 25.4); // half 9mm to add to both sides
      let rowPixelsHalf9mm = (96 * minTouch_mm) / (2 * 25.4);
      if ((rect.width * minPercent) > colPixelsHalf9mm) {
        colPixelsHalf9mm = rect.width * minPercent;
      }
      if ((rect.height * minPercent) > rowPixelsHalf9mm) {
        rowPixelsHalf9mm = rect.height * minPercent;
      }
      console.log(`[REDRAW_TOUCHZONE]: enlarge by ${colPixelsHalf9mm} x ${rowPixelsHalf9mm}`);
      console.log(`[REDRAW_TOUCHZONE] touchZone: canvas ${rect.width} x ${rect.height}`);
        
        try {
            
            // Get the transform from the item (or use default if not present)
            // default for test-modules.html use only
            const transform = item.transform ? {...item.transform} : { x: 0, y: 0, scale: 1.0 };
            console.log(`[DRAWING_TOUCHZONE] drawTouchZone: using transform - x=${transform.x}, y=${transform.y}, scale=${transform.scale}`);
            // Check if touchZone should be visible
            if (item.visible === false) {
                console.log('[DRAWING_TOUCHZONE] TouchZone not visible, skipping drawing');
                return;
            }
            
            // Default offsets to 0 if not specified
            const xOffset = parseFloat(item.xOffset || 0);
            const yOffset = parseFloat(item.yOffset || 0);
            
            // Default sizes to 1 if not specified
            let xSize = parseFloat(item.xSize || 1);
            let ySize = parseFloat(item.ySize || 1);
            
            // Get the centered flag
            const centered = item.centered === 'true' || item.centered === true;
            
            console.log(`[DRAWING_TOUCHZONE] TouchZone original properties: xOffset=${xOffset}, yOffset=${yOffset}, xSize=${xSize}, ySize=${ySize}, centered=${centered}`);
                       
            const transformedXOffset = xOffset*transform.scale;
            const transformedYOffset = yOffset*transform.scale;
            const transformedXSize = xSize*transform.scale;
            const transformedYSize = ySize*transform.scale;
            
            console.log(`[DRAWING_TOUCHZONE] TouchZone after transform scale: xOffset=${transformedXOffset}, yOffset=${transformedYOffset}, xSize=${transformedXSize}, ySize=${transformedYSize}`);
            
            // Calculate the starting point (top-left) and dimensions based on touchZone properties
            let startX, startY, width, height;
            
            // Centered, as pfodApp places it (V2_ImageActiveAreaUpdate sortRect
            // then setRect): a negative size first reflects the zone about its
            // offset, then it is centred on that — the same as centred
            // rectangles, so a zone still overlays its rectangle.
            if (centered) {
                width = Math.abs(transformedXSize);
                height = Math.abs(transformedYSize);
                startX = transformedXOffset + Math.min(transformedXSize, 0) - width / 2;
                startY = transformedYOffset + Math.min(transformedYSize, 0) - height / 2;
                console.log(`[DRAWING_TOUCHZONE] Centered touchZone: Position set to (${startX},${startY}), size set to ${width}x${height}`);
            } else {
                // For non-centered touchZones, handle negative sizes
                if (transformedXSize >= 0) {
                    startX = transformedXOffset;
                    width = transformedXSize;
                } else {
                    // Negative width - draw touchZone left from offset
                    startX = transformedXOffset + transformedXSize; // Move start point left
                    width = Math.abs(transformedXSize);
                    console.log(`[DRAWING_TOUCHZONE] Negative width: Position adjusted to x=${startX}, width=${width}`);
                }
                
                if (transformedYSize >= 0) {
                    startY = transformedYOffset;
                    height = transformedYSize;
                } else {
                    // Negative height - draw touchZone up from offset
                    startY = transformedYOffset + transformedYSize; // Move start point up
                    height = Math.abs(transformedYSize);
                    console.log(`[DRAWING_TOUCHZONE] Negative height: Position adjusted to y=${startY}, height=${height}`);
                }
            }
            
            // Apply the translation component of the transform
            const translatedX = transform.x + startX;
            const translatedY = transform.y + startY;
            
            console.log(`[DRAWING_TOUCHZONE] TouchZone after transform translation: x=${translatedX}, y=${translatedY}, width=${width}, height=${height}`);
            
            // Apply canvas scaling to get actual pixel coordinates
            let scaledX = translatedX * this.canvas.scaleX;
            let scaledY = translatedY * this.canvas.scaleY;
            let scaledWidth = width * this.canvas.scaleX;
            let scaledHeight = height * this.canvas.scaleY;
            console.log(`[DRAWING_TOUCHZONE] TouchZone after canvas scaling: x=${scaledX}, y=${scaledY}, width=${scaledWidth}, height=${scaledHeight}`);

            // The outline is the touchZone as sent, unless the page URL has
            // ?touchZoneEnlarged (window.PFOD_ENLARGED_TOUCHZONES, set in
            // pfodCommon.html).  Then it is the area that actually responds
            // to a touch: the zone enlarged by colPixelsHalf9mm /
            // rowPixelsHalf9mm on every side, clipped to the canvas — as
            // pfodApp shows active regions (V2_ImageActiveAreaUpdate.addToImage)
            // and as pfodWebMouse hit-tests.  The half-9mm values are CSS
            // pixels of the on-screen canvas (rect), so they are converted to
            // canvas pixels here.
            let outlineLeft = scaledX;
            let outlineTop = scaledY;
            let outlineRight = scaledX + scaledWidth;
            let outlineBottom = scaledY + scaledHeight;
            if (window.PFOD_ENLARGED_TOUCHZONES) {
                const cssToCanvasX = rect.width > 0 ? this.canvas.width / rect.width : 1;
                const cssToCanvasY = rect.height > 0 ? this.canvas.height / rect.height : 1;
                const extraX = colPixelsHalf9mm * cssToCanvasX;
                const extraY = rowPixelsHalf9mm * cssToCanvasY;
                outlineLeft   = Math.max(0, outlineLeft - extraX);
                outlineTop    = Math.max(0, outlineTop - extraY);
                outlineRight  = Math.min(this.canvas.width, outlineRight + extraX);
                outlineBottom = Math.min(this.canvas.height, outlineBottom + extraY);
            }

            // Round to whole pixels for sharp edges
            const roundedX = Math.round(outlineLeft);
            const roundedY = Math.round(outlineTop);
            const minPixelSize = 2; // Minimum size to ensure visibility
            const roundedWidth = Math.max(Math.round(outlineRight - outlineLeft), minPixelSize);
            const roundedHeight = Math.max(Math.round(outlineBottom - outlineTop), minPixelSize);

            console.log(`[DRAWING_TOUCHZONE] TouchZone outline (${window.PFOD_ENLARGED_TOUCHZONES ? 'enlarged' : 'as sent'}) after rounding: x=${roundedX}, y=${roundedY}, width=${roundedWidth}, height=${roundedHeight}`);
            
            // Store original styles
            const originalStroke = this.ctx.strokeStyle;
            const originalFill = this.ctx.fillStyle;
            const originalFont = this.ctx.font;
            const originalTextAlign = this.ctx.textAlign;
            const originalTextBaseline = this.ctx.textBaseline;
            const originalLineWidth = this.ctx.lineWidth;
            const originalLineDash = this.ctx.setLineDash;
            
            // Set touchZone-specific style
            this.ctx.strokeStyle = 'rgba(0, 128, 255, 0.7)';
          //  this.ctx.lineWidth = 2;
            
            // Draw touchZone as dashed rectangle
            this.ctx.beginPath();
            this.ctx.setLineDash([5, 3]); // 5px dash, 3px gap
            this.ctx.strokeRect(roundedX, roundedY, roundedWidth, roundedHeight);
            this.ctx.beginPath();
            const doubleLinePixels = -2; // draw line inside
            this.ctx.strokeRect(roundedX-doubleLinePixels, roundedY-doubleLinePixels, roundedWidth+2*doubleLinePixels, roundedHeight+2*doubleLinePixels);

            this.ctx.setLineDash([]); // Reset to solid line
//            this.ctx.beginPath();
//            this.ctx.strokeRect(roundedX, roundedY, roundedWidth, roundedHeight);
            
//            console.log(`[DRAWING_TOUCHZONE] TouchZone item `, JSON.stringify(item,null,2));
//            console.log(`[DRAWING_TOUCHZONE] TouchZone item.cmdName ${item.cmdName}`);
//            console.log(`[DRAWING_TOUCHZONE] TouchZone item.cmd ${item.cmd}`);

            // Draw command text if present
                this.ctx.fillStyle = 'rgba(0, 128, 255, 0.7)';
                this.ctx.font = '16px Roboto, Arial, sans-serif';
                this.ctx.textAlign = 'center';
                this.ctx.textBaseline = 'top'; //'middle';
            if (item.cmdName !== undefined) {
                this.ctx.fillText(item.cmdName, roundedX + roundedWidth / 2, roundedY + 5);
            } else {
                this.ctx.fillText(item.cmd, roundedX + roundedWidth / 2, roundedY + 5);
            }  
                // Draw filter text if present
                if (item.filter !== undefined) {
                    const filterText = `f:${item.filter}`;
                    this.ctx.font = '16px Roboto, Arial, sans-serif';
                    this.ctx.textAlign = 'left';
                    this.ctx.textBaseline = 'top';
                    this.ctx.fillText(filterText, roundedX + 5, roundedY + 5);
                }
                
                // Draw idx text if present
                let idxText;
                if ((item.idx !== undefined) && (item.idx > 0)) {
                    if (item.idxName !== undefined) {
                      idxText = `i:${item.idxName}`;
                    } else {
                     idxText = `i:${item.idx}`;
                    }                  
                    this.ctx.font = '10px Roboto, Arial, sans-serif';
                    this.ctx.textAlign = 'right';
                    this.ctx.textBaseline = 'top';
                    this.ctx.fillText(idxText, roundedX + roundedWidth - 5, roundedY + 5);
                }
           
            
            // Restore original styles
            this.ctx.strokeStyle = originalStroke;
            this.ctx.fillStyle = originalFill;
            this.ctx.font = originalFont;
            this.ctx.textAlign = originalTextAlign;
            this.ctx.textBaseline = originalTextBaseline;
            this.ctx.lineWidth = originalLineWidth;
            this.ctx.setLineDash = originalLineDash;


            
            console.log('[DRAWING_TOUCHZONE] TouchZone drawing completed');
        } catch (error) {
            console.error('[DRAWING_TOUCHZONE] Error in drawTouchZone:', error);
        }
    }

    // Draw a circle
    drawCircle(item) {
        console.log('[DRAWING_CIRCLE] Drawing circle - Raw item:', JSON.stringify(item));

        // Check if circle should be visible
        if (item.visible === false) {
            console.log('[DRAWING_CIRCLE] Circle not visible, skipping drawing');
            return;
        }

        try {
            const transform = item.transform || { x: 0, y: 0, scale: 1.0 };
            const xOffset = parseFloat(item.xOffset || 0);
            const yOffset = parseFloat(item.yOffset || 0);
            // Use ?? not || — radius:0 is legitimate (invisible zero-radius circle).
            // Clamp negative radius to 0 to match Android V2_ImageCircleUpdate.getRadius().
            let radius = parseFloat(item.radius ?? 1);
            if (radius < 0) radius = 0;
            const filled = item.filled === 'true' || item.filled === true;

            console.log(`[DRAWING_CIRCLE] Circle properties: xOffset=${xOffset}, yOffset=${yOffset}, radius=${radius}, filled=${filled}`);

            // Apply transform to position and radius
            const transformedX = (xOffset * transform.scale) + transform.x;
            const transformedY = (yOffset * transform.scale) + transform.y;
            const transformedRadius = radius * transform.scale;

            console.log(`[DRAWING_CIRCLE] Circle after transform: center=(${transformedX}, ${transformedY}), radius=${transformedRadius}`);

            // Apply canvas scaling
            const canvasX = transformedX * this.canvas.scaleX;
            const canvasY = transformedY * this.canvas.scaleY;
            const canvasRadius = transformedRadius * this.canvas.scaleX;

            console.log(`[DRAWING_CIRCLE] Circle after canvas scaling: center=(${canvasX}, ${canvasY}), radius=${canvasRadius}`);

            // Draw the circle.  Android uses FILL_AND_STROKE for filled, STROKE for unfilled.
            this.ctx.beginPath();
            this.ctx.arc(canvasX, canvasY, canvasRadius, 0, 2 * Math.PI);

            if (filled) {
                console.log(`[DRAWING_CIRCLE] Filling+stroking circle at (${canvasX}, ${canvasY}) with radius ${canvasRadius}`);
                this.ctx.fill();
                this.ctx.stroke();
            } else {
                console.log(`[DRAWING_CIRCLE] Stroking circle at (${canvasX}, ${canvasY}) with radius ${canvasRadius}`);
                this.ctx.stroke();
            }

            console.log('[DRAWING_CIRCLE] Circle drawing completed');
        } catch (error) {
            console.error('[DRAWING_CIRCLE] Error in drawCircle:', error);
        }
    }

    // Draw an arc
    drawArc(item) {
        console.log('[DRAWING_ARC] Drawing arc - Raw item:', JSON.stringify(item));

        // Check if arc should be visible
        if (item.visible === false) {
            console.log('[DRAWING_ARC] Arc not visible, skipping drawing');
            return;
        }

        try {
            const transform = item.transform || { x: 0, y: 0, scale: 1.0 };
            const xOffset = parseFloat(item.xOffset || 0);
            const yOffset = parseFloat(item.yOffset || 0);
            // Use ?? not || — radius:0 is legitimate (invisible zero-radius arc).
            // Clamp negative radius to 0 to match Android V2_ImageCircleUpdate.getRadius().
            let radius = parseFloat(item.radius ?? 1);
            if (radius < 0) radius = 0;
            const filled = item.filled === 'true' || item.filled === true;
            const startDegrees = -parseFloat(item.start || 0); // angles go anti-clockwise
            // Use ?? not || — angle:0 is a legitimate value (zero-sweep arc / tick
            // mark) and must NOT be replaced with the default 90°.  The earlier
            // `|| 90` rewrote 0 to 90 and produced visible black pie wedges
            // wherever the device sent a zero-angle marker.
            const angleDegrees = parseFloat(item.angle ?? 90);

            console.log(`[DRAWING_ARC] Arc properties: xOffset=${xOffset}, yOffset=${yOffset}, radius=${radius}, filled=${filled}, start=${startDegrees}°, angle=${angleDegrees}°`);

            // Convert degrees to radians
            // Note: Canvas uses radians where 0 is 3 o'clock, positive is clockwise
            // The specification says +ve is anti-clockwise, -ve is clockwise
            // So we need to negate the angles to match the specification
            const startRadians = (startDegrees * Math.PI) / 180;
            const endRadians = startRadians - ((angleDegrees * Math.PI) / 180);
            const anticlockwise = angleDegrees < 0; // +ve angle = anti-clockwise in specification

            console.log(`[DRAWING_ARC] Arc angles: start=${startRadians}rad, end=${endRadians}rad, anticlockwise=${anticlockwise}`);

            // Apply transform to position and radius
            const transformedX = (xOffset * transform.scale) + transform.x;
            const transformedY = (yOffset * transform.scale) + transform.y;
            const transformedRadius = radius * transform.scale;

            console.log(`[DRAWING_ARC] Arc after transform: center=(${transformedX}, ${transformedY}), radius=${transformedRadius}`);

            // Apply canvas scaling
            const canvasX = transformedX * this.canvas.scaleX;
            const canvasY = transformedY * this.canvas.scaleY;
            const canvasRadius = transformedRadius * this.canvas.scaleX;

            console.log(`[DRAWING_ARC] Arc after canvas scaling: center=(${canvasX}, ${canvasY}), radius=${canvasRadius}`);

            // Draw the arc
            this.ctx.beginPath();
                // For filled arcs, draw from center to create a pie slice
            this.ctx.moveTo(canvasX, canvasY);
            this.ctx.arc(canvasX, canvasY, canvasRadius, startRadians, endRadians, !anticlockwise);
            this.ctx.closePath();
            // Stroke width for a FILLED arc, kept as its own setting
            // because it is what the gauge's ring seam turns on.
            //
            // The path is a pie, so a filled arc's stroke traces its own
            // two straight edges as well as its rim, and that stroke is
            // what a filled mask arc uses to cover the strokes beneath
            // it. Widening it to 3 made the mask cover them outright. At
            // 2 it matches the global width set once per redraw
            // (redrawCanvasImpl), so a filled arc strokes exactly like
            // every other item and a drawing that needs a mark to stay
            // visible paints it ABOVE whatever would cover it (index it
            // after the mask) rather than relying on width.
            const originalArcLineWidth = this.ctx.lineWidth;
            if (filled) {
                this.ctx.lineWidth = 2;
                console.log(`[DRAWING_ARC] Filling arc pie slice at (${canvasX}, ${canvasY}) with radius ${canvasRadius}`);
                this.ctx.fill();
            }
            // Every arc is stroked, filled or not.
            //
            // An earlier attempt skipped the stroke on filled arcs
            // (`if (!filled || angleDegrees === 0)`) to stop a filled arc
            // painting radial lines along its own straight edges. That
            // removed the hairline but took the covering power with it,
            // and a zero-sweep tick — whose stroke IS the mark, running
            // from the centre out — then had nothing to bury its inner
            // half. Drawings solve that with paint order instead.
            this.ctx.stroke();
            this.ctx.lineWidth = originalArcLineWidth;
            console.log('[DRAWING_ARC] Arc drawing completed');
        } catch (error) {
            console.error('[DRAWING_ARC] Error in drawArc:', error);
        }
    }
}

// Export as global for browser compatibility
window.Redraw = Redraw;
window.pfodColorTagToHex = pfodColorTagToHex;
window.xtermColorToHex = xtermColorToHex;
window.parsePfodInlineSegments = parsePfodInlineSegments;