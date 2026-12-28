const B = import.meta.dir;
const tails = ["L89.5 88 L81 98 L72.5 88 L64 98 L55.5 88 L47 98 L38.5 88 Z", "L89.5 95 L81 89 L72.5 98 L64 89 L55.5 98 L47 89 L38.5 95 Z"];
type F = { fill?: string; op?: number; line?: string; face?: "fwd" | "left" | "right" | "shut" | "scared" | "wide"; ink?: string; tail?: number; dx?: number; dy?: number; lt?: boolean };
function frame(f: F) {
  const face = f.face ?? "fwd", ink = f.ink ?? "#ffe4c4", dx = face === "left" ? -4 : face === "right" ? 4 : 3;
  const eyes = face === "shut"
    ? `<path d="M46 62q8 6 16 0M70 62q8 6 16 0" stroke="#1e1b4b" stroke-width="4" fill="none" stroke-linecap="round"/>`
    : face === "scared"
      ? `<circle cx="53" cy="57" r="5" fill="${ink}"/><circle cx="75" cy="57" r="5" fill="${ink}"/><path d="M40 80l8-7 8 7 8-7 8 7 8-7 8 7" stroke="${ink}" stroke-width="4.5" fill="none" stroke-linejoin="round" stroke-linecap="round"/>`
      : [54, 78].map((x) => `<ellipse cx="${x}" cy="60" rx="9" ry="${face === "wide" ? 13 : 11}" fill="#fff" ${f.lt ? 'stroke="#1e1b4b" stroke-width="4"' : ""}/><circle cx="${x + (face === "wide" ? 0 : dx)}" cy="62" r="4.6" fill="#1e1b4b"/>`).join("");
  const [a, b] = (f.fill ?? "#67e8f9,#6366f1").split(",");
  return `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="14 14 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b ?? a}"/></linearGradient></defs><g transform="translate(${f.dx ?? 0} ${f.dy ?? 0})"><path d="M30 98V64A34 34 0 0 1 98 64V98${tails[f.tail ?? 0]}" fill="url(#g)" fill-opacity="${f.op ?? 1}" stroke="${f.line ?? "none"}" stroke-width="4" stroke-linejoin="round"/>${eyes}</g></svg>`)}")`;
}
function clip(id: string, cls: string, frames: F[], fps: number, times: string) {
  const step = 100 / frames.length, rest = frames[times === "infinite" ? 0 : frames.length - 1]!;
  return `.${cls}{background-image:${frame(rest)};animation:${id}-${cls} ${(frames.length / fps).toFixed(2)}s steps(1) ${times}}@keyframes ${id}-${cls}{${frames.map((f, i) => `${(i * step).toFixed(2)}%{background-image:${frame(f)}}`).join("")}100%{background-image:${frame(rest)}}}`;
}
const v8 = Array.from({ length: 8 }, (_, i) => (1 - Math.cos((2 * Math.PI * i) / 8)) / 2);
const run: F[] = v8.map((v, i) => ({ tail: (i >> 1) % 2, dx: -8 + v * 16, dy: i % 4 < 2 ? 2 : -2 }));
const on: F[] = (["left", "left", "left", "shut", "right", "right", "right", "shut"] as const).map((face) => ({ face }));
const base = (k: string) => clip(k, "run", run, 8, "infinite") + clip(k, "idle", on, 4, "infinite") + `.off{background-image:${frame({ fill: "#a6adc8,#7f849c", op: 0.6, face: "shut" })}}`;
const wob = [-6, 6, -6, 6, -3, 3, 0];
const blue: F = { fill: "#2f4bff", op: 0.55, line: "#93a5ff", face: "scared" };
const white: F = { fill: "#ffffff", op: 0.92, line: "#ffffff", face: "scared", ink: "#e11d48" };
const clear: F = { fill: "#ffffff", op: 0.06, line: "#c7d2fe", face: "scared", ink: "#ffffff" };
const red: F = { fill: "#f43f5e", op: 0.5, line: "#fda4af", face: "scared", ink: "#fff1f2" };
const norm: F = {};
const items: [string, string, string, F[], number][] = [
  ["A", "Scared, see-through blue", "Turns see-through blue with a wavy mouth, like the Pac-Man ghost after a power ball. It shakes once, then holds.", [norm, norm, ...wob.map((dx, i) => ({ ...blue, dx, tail: i % 2 })), blue], 10],
  ["B", "Scared, flashing", "The same scared face, flashing blue and white like when the power ball is about to run out. Four flashes, then it stays see-through blue.", [norm, blue, blue, white, blue, white, blue, white, blue, white, blue], 5],
  ["C", "Outline only", "The color drains out and only an outline with the scared face is left. The most see-through one with a body.", [norm, { op: 0.75, line: "#c7d2fe" }, { op: 0.45, line: "#c7d2fe", face: "wide" }, { op: 0.2, line: "#c7d2fe", face: "wide" }, { ...clear, dx: -4 }, { ...clear, dx: 4 }, { ...clear, dx: -3 }, clear], 7],
  ["D", "Only the eyes left", "The body fades away and only the two eyes stay, like a ghost that Pac-Man ate. They look left and right once, then stop.", [norm, { ...blue, dx: -5 }, { ...blue, dx: 5 }, { op: 0.3, face: "wide" }, { op: 0.1, face: "wide" }, { op: 0, face: "left" }, { op: 0, face: "left" }, { op: 0, face: "right" }, { op: 0, face: "right" }, { op: 0, face: "wide" }], 6],
  ["E", "Scared, see-through red", "The same scared ghost in see-through red. It shakes once, then holds. Red stands out most from the normal blue ghost.", [norm, norm, ...wob.map((dx, i) => ({ ...red, dx, tail: i % 2 })), red], 10],
];
const dark: Record<string, string> = { "#93a5ff": "#1d2fc9", "#ffffff": "#e11d48", "#c7d2fe": "#1e1b4b", "#fda4af": "#9f1239" };
const lt = (f: F): F => ({ ...f, lt: true, line: f.line && dark[f.line], ink: f.face === "scared" ? (f.ink === "#e11d48" ? f.ink : "#1e1b4b") : f.ink });
const css = `.root{font:15px/1.5 system-ui,sans-serif;max-width:920px;margin:0 auto;padding:36px 20px 140px;color:inherit}.root h1{font-size:24px;margin:0 0 4px}.root p{margin:0 0 6px;max-width:65ch}.note{opacity:.8}
.m{display:inline-block;width:26px;height:26px;background-repeat:no-repeat;background-size:contain;background-position:center}
.bars{display:grid;gap:10px;margin:22px 0}.bar{display:flex;align-items:center;gap:18px;border-radius:4px;padding:0 14px}.bar b{margin-right:auto;font:600 13px system-ui}
.lin{height:48px;background:#1b0b3a;color:#cdd6f4;font:15px monospace}.mac{height:30px;background:#ececf0;color:#1d1d1f;font:13px system-ui}.mac .m{width:22px;height:22px}.win{height:48px;background:#202020;color:#fff;font:12px system-ui}.win .m{width:20px;height:20px}
.big{display:flex;align-items:center;gap:22px;background:#1b0b3a;color:#cdd6f4;border-radius:6px;padding:18px 22px;margin-bottom:14px}.big .m{width:150px;height:150px;flex:none}.big b{font-size:18px}
.states{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:14px}.s{background:#1b0b3a;color:#cdd6f4;border-radius:6px;padding:14px}.s b{display:block;margin-top:10px}.s small{color:#a6adc8}.z{height:108px;display:flex;align-items:center;justify-content:center}.z .m{width:84px;height:84px}
button.r{margin-top:12px;font:inherit;padding:8px 14px;border-radius:6px;border:1px solid #7287fd;background:transparent;color:inherit;cursor:pointer}button.r:focus-visible{outline:2px solid #7287fd;outline-offset:2px}
@media (prefers-reduced-motion:reduce){.m{animation:none!important}}`;
const states = [["run", "Jobs running", "Swimming tail"], ["idle", "On", "Looks left and right"], ["off", "Off", "Asleep"]];
await Bun.write(`${B}/ghost-animations/round-2.md`, `---
name: ghost-animations
title: How should the ghost show a problem?
theme: dark
labels:
${items.map(([k, n]) => `  ${k}: "${n}"`).join("\n")}
reject_reasons:
  hard to see: hard to see
  too close to normal: too close to normal
---

${items.map(([k, n, d, fr, fps]) => `::: ${k}
<style>@scope{${css}${base(k)}${clip(k, "err", fr, fps, "1")}${clip(k, "lerr", fr.map(lt), fps, "1")}}</style>
<div class="root" data-verify-root="ghost-animations">
<h1>${n}</h1><p>${d}</p>
<div class="big"><span class="m err"></span><div><b>Problem: DeeGee does not answer</b><br><button class="r" type="button" onclick="this.closest('.root').querySelectorAll('.err').forEach(e=>{e.style.animation='none';void e.offsetWidth;e.style.animation=''})">Play it again</button></div></div>
<div class="bars">${[["lin", "Linux"], ["mac", "Mac"], ["win", "Windows"]].map(([c, t]) => `<div class="bar ${c}"><b>${t}, real size: running, on, off, problem</b>${["run", "idle", "off", "err"].map((s) => `<span class="m ${s === "err" && c === "mac" ? "err lerr" : s}"></span>`).join("")}</div>`).join("")}</div>
<p class="note">The other three states are the same in all five versions:</p>
<div class="states">${states.map(([c, t, s]) => `<div class="s"><div class="z"><span class="m ${c}"></span></div><b>${t}</b><small>${s}</small></div>`).join("")}</div>
</div>
:::`).join("\n\n")}
`);
