// Gradient text for `decks pdf` (S4). Chrome's PDF backend cannot keep `background-clip: text` vector:
// every gradient text run lands in the PDF as a large bitmap, so a single title can outweigh the rest
// of the deck. Before printing, this script redraws each such run as SVG text filled with the same
// gradient, which Chrome prints as real vector text (selectable, sharp at any zoom).
//
// It runs inside the page (serialized with `vectorTextScript`) after the layout is the print layout
// (print media at the 1600x900 page size). The original element keeps its box, so nothing reflows: it
// only stops painting (`visibility: hidden`), and one absolutely positioned SVG per line fragment is
// drawn over it. The gradient keeps CSS slice semantics: an inline element's fragments share one
// gradient laid out as if the fragments were joined on a single line.
//
// Only what can be reproduced exactly is converted: a single horizontal `linear-gradient` (90deg or
// `to right`) on an element that holds only text. Anything else is left untouched and prints as before.
function vectorizeGradientText() {
  const SVG = "http://www.w3.org/2000/svg";

  // Split on commas outside parentheses: "90deg, rgb(1, 2, 3) 10%" -> ["90deg", "rgb(1, 2, 3) 10%"].
  const splitTop = (value) => {
    const parts = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < value.length; i++) {
      if (value[i] === "(") depth++;
      else if (value[i] === ")") depth--;
      else if (value[i] === "," && depth === 0) {
        parts.push(value.slice(start, i).trim());
        start = i + 1;
      }
    }
    parts.push(value.slice(start).trim());
    return parts;
  };

  // Horizontal linear gradient -> [{ color, offset }] with offsets in px resolved against `width`,
  // following the CSS rules for missing and decreasing stop positions. Null when not reproducible.
  const parseGradient = (image, width) => {
    const match = /^linear-gradient\((.*)\)$/.exec(image.trim());
    if (!match) return null;
    const parts = splitTop(match[1]);
    const direction = parts[0];
    if (direction !== "90deg" && direction !== "to right") return null;
    const stops = [];
    for (const part of parts.slice(1)) {
      const stop = /^(.*?)((?:\s+-?[\d.]+(?:%|px))*)$/.exec(part);
      const color = stop[1].trim();
      const positions = stop[2].trim() ? stop[2].trim().split(/\s+/) : [];
      if (!color || positions.length > 2) return null;
      const px = positions.map((p) => (p.endsWith("%") ? (parseFloat(p) / 100) * width : parseFloat(p)));
      if (px.length === 0) stops.push({ color, offset: null });
      for (const offset of px) stops.push({ color, offset });
    }
    if (stops.length < 2) return null;
    if (stops[0].offset === null) stops[0].offset = 0;
    if (stops[stops.length - 1].offset === null) stops[stops.length - 1].offset = width;
    let max = -Infinity;
    for (let i = 0; i < stops.length; i++) {
      if (stops[i].offset === null) {
        let j = i;
        while (stops[j].offset === null) j++;
        const from = stops[i - 1].offset;
        const step = (stops[j].offset - from) / (j - i + 1);
        for (let k = i; k < j; k++) stops[k].offset = from + step * (k - i + 1);
      }
      max = Math.max(max, stops[i].offset);
      stops[i].offset = max;
    }
    return stops;
  };

  const onlyText = (el) => [...el.childNodes].every((node) => node.nodeType === Node.TEXT_NODE);
  const clipsText = (style) =>
    style.backgroundClip === "text" || style.webkitBackgroundClip === "text";

  const measure = document.createElement("canvas").getContext("2d");
  let converted = 0;

  for (const el of [...document.querySelectorAll("body *")]) {
    const style = getComputedStyle(el);
    if (!clipsText(style) || !onlyText(el) || style.visibility !== "visible") continue;
    const boxes = [...el.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (boxes.length === 0) continue;
    const total = boxes.reduce((sum, r) => sum + r.width, 0);
    const stops = parseGradient(style.backgroundImage, total);
    if (!stops) continue;

    // Group the visible characters by the line fragment they sit on.
    const lines = boxes.map(() => ({ text: "", left: Infinity, right: -Infinity }));
    const range = document.createRange();
    for (const node of el.childNodes) {
      for (let i = 0; i < node.data.length; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const rect = [...range.getClientRects()].find((r) => r.width > 0 || r.height > 0);
        if (!rect) continue; // collapsed whitespace
        const mid = rect.top + rect.height / 2;
        const index = boxes.findIndex((b) => mid >= b.top && mid <= b.bottom && rect.left >= b.left - 1);
        if (index < 0) continue;
        const line = lines[index];
        const ch = /\s/.test(node.data[i]) ? " " : node.data[i];
        if (ch === " " && (line.text === "" || line.text.endsWith(" "))) continue;
        line.text += ch;
        if (ch !== " ") {
          line.left = Math.min(line.left, rect.left);
          line.right = Math.max(line.right, rect.right);
        }
      }
    }
    if (lines.some((line) => line.text.trim() && line.left === Infinity)) continue;

    measure.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const ascent = measure.measureText("Hg").fontBoundingBoxAscent;

    // Out-of-flow anchor right after the element: keeps the text order of the PDF and changes no layout.
    const anchor = document.createElement("span");
    anchor.style.cssText = "position:absolute;width:0;height:0;margin:0;padding:0;border:0;visibility:visible";
    el.after(anchor);
    const origin = anchor.getBoundingClientRect();

    let offset = 0;
    boxes.forEach((box, i) => {
      const line = lines[i];
      const text = line.text.trim();
      if (text) {
        const id = `decks-vgrad-${converted}-${i}`;
        const svg = document.createElementNS(SVG, "svg");
        svg.setAttribute("width", box.width);
        svg.setAttribute("height", box.height);
        svg.style.cssText = `position:absolute;left:${box.left - origin.left}px;top:${box.top - origin.top}px;overflow:visible`;
        const defs = document.createElementNS(SVG, "defs");
        const grad = document.createElementNS(SVG, "linearGradient");
        grad.setAttribute("id", id);
        grad.setAttribute("gradientUnits", "userSpaceOnUse");
        grad.setAttribute("x1", -offset);
        grad.setAttribute("x2", total - offset);
        grad.setAttribute("y1", 0);
        grad.setAttribute("y2", 0);
        for (const stop of stops) {
          const s = document.createElementNS(SVG, "stop");
          s.setAttribute("offset", total ? stop.offset / total : 0);
          s.setAttribute("stop-color", stop.color);
          grad.append(s);
        }
        defs.append(grad);
        const label = document.createElementNS(SVG, "text");
        label.textContent = text;
        label.setAttribute("x", line.left - box.left);
        label.setAttribute("y", ascent);
        label.setAttribute("fill", `url(#${id})`);
        label.setAttribute("textLength", line.right - line.left);
        label.setAttribute("lengthAdjust", "spacing");
        label.style.cssText = [
          `font-family:${style.fontFamily}`,
          `font-size:${style.fontSize}`,
          `font-weight:${style.fontWeight}`,
          `font-style:${style.fontStyle}`,
          `font-stretch:${style.fontStretch}`,
          `font-kerning:${style.fontKerning}`,
          `font-feature-settings:${style.fontFeatureSettings}`,
          `font-variant:${style.fontVariant}`,
          `letter-spacing:${style.letterSpacing}`,
          `word-spacing:${style.wordSpacing}`,
          `text-transform:${style.textTransform}`,
          "white-space:pre",
        ].join(";");
        svg.append(defs, label);
        anchor.append(svg);
      }
      offset += box.width;
    });
    // The SVG carries the words now (selectable once, and part of the heading the PDF bookmarks are
    // named after, since the anchor sits inside it); the hidden original adds no duplicate text.
    el.style.visibility = "hidden";
    converted++;
  }
  return converted;
}

export const vectorTextScript = `(${vectorizeGradientText.toString()})()`;
