/** The operator sheet and the self-contained customer export share one palette and one layout. */
export const SHEET_CSS = `
.qp-shell {
  --qp-ui: var(--font-ui, "Geo Sans SC", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif);
  --qp-figures: "Avenir Next", -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
  --qp-data: "SFMono-Regular", "SF Mono", "Cascadia Code", Menlo, Consolas, "Liberation Mono", monospace;
  --ink: var(--geo-ink, #102a43); --sub: #425875; --muted: #526983;
  --price: var(--geo-blue-600, #0958d9); --blue: var(--geo-blue, #1677ff);
  --line: #dce6f2; --track: #dce6f3; --ice: #f4f8ff; --focus: #0957c9;
  --r: #2269ed; --r-ink: #154bb0; --i: #6c5ce7; --i-ink: #5141b0;
  --e: #008d76; --e-ink: #006956; --c: #ca377f; --c-ink: #982259;
  --g: #008cb6; --g-ink: #006381;
  --ease: cubic-bezier(.2,.78,.25,1); --gutter: clamp(18px,3.8cqw,44px);
  container: price / inline-size; box-sizing: border-box; width: 100%; max-width: 1140px; margin-inline: auto;
  color-scheme: light; color: var(--ink); font: 400 15px/1.55 var(--qp-ui); -webkit-font-smoothing: antialiased;
}
.qp-shell *, .qp-shell *::before, .qp-shell *::after { box-sizing: border-box; }
.qp-shell :where(h1,h2,h3,p,ol,ul) { margin: 0; }
.qp-shell ::selection { background: #bedbff; color: #082868; }
.qp-paper { background: #fff; border: 1px solid var(--line); border-radius: 16px; overflow: clip; }
.qp-head {
  position: relative; isolation: isolate; overflow: hidden; display: flex; align-items: center; justify-content: space-between;
  flex-wrap: wrap; gap: 16px; padding: 24px var(--gutter);
  color: #fff; background: linear-gradient(110deg,#183b98 0%,#114bc3 53%,#0966da 100%);
}
/* Two planes cut on the same diagonal as the workspace's blue diamond. No image or font request in exports. */
.qp-head::before, .qp-head::after { content: ""; position: absolute; z-index: -1; inset-block: 0; pointer-events: none; }
.qp-head::before { left: 43%; width: 37%; background: #4b8cff; opacity: .30; clip-path: polygon(35% 0,100% 0,37% 100%,0 100%); }
.qp-head::after { left: 53%; width: 30%; background: #66d0ff; opacity: .19; clip-path: polygon(5% 0,100% 0,20% 100%); }
.qp-brandbox, .qp-tools, .qp-command, .qp-nameplate, .qp-fingerprint, .qp-amt, .qp-kind, .qp-zero, .qp-steps { display: flex; align-items: center; }
.qp-brandbox { gap: 14px; min-width: 0; } .qp-head > div { max-width: 100%; min-width: 0; } .qp-brandbox > div { min-width: 0; }
.qp-sign { display: block; width: 45px; height: 45px; flex: none; }
.qp-nameplate { gap: 9px; flex-wrap: wrap; }
.qp-nameplate h1 { font: 700 clamp(23px,2.65cqw,30px)/1.25 var(--qp-ui); letter-spacing: .005em; color: #fff; text-wrap: balance; }
.qp-brandbox p { color: #dceaff; font-size: 13px; line-height: 1.45; margin: 5px 0 0; letter-spacing: .025em; overflow-wrap: anywhere; }
.qp-tag { color: #f5f9ff; background: #204698; border: 1px solid #7098e6; border-radius: 5px; padding: 1px 6px; font-size: 12px; }
.qp-tools { gap: 9px; flex-wrap: wrap; }
.qp-switch { display: grid; grid-template-columns: 1fr 1fr; isolation: isolate; position: relative; padding: 3px; border-radius: 9px; background: #0e3690; border: 1px solid #6595e7; }
.qp-switch::before { content: ""; position: absolute; z-index: -1; top: 3px; bottom: 3px; left: 3px; width: calc(50% - 3px); background: #fff; border-radius: 6px; transform: translateX(0); transition: transform 170ms var(--ease); }
.qp-switch[data-basis=bundle]::before { transform: translateX(100%); }
.qp-shell button, .qp-shell a { font: inherit; }
.qp-switch button, .qp-command { appearance: none; cursor: pointer; white-space: nowrap; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
.qp-switch button { border: 0; border-radius: 6px; background: transparent; color: #e5f0ff; min-height: 34px; padding: 5px 11px; font: 600 13px/1.4 var(--qp-ui); }
.qp-switch button[aria-pressed=true] { color: #103fa4; }
.qp-shell .qp-command { border: 1px solid #c9d9ed; border-radius: 8px; justify-content: center; padding: 7px 11px; min-height: 40px; gap: 6px; color: #19477b; background: white; text-decoration: none; font: 600 13px/1.4 var(--qp-ui); transition: background-color 140ms,border-color 140ms,transform 140ms var(--ease); }
.qp-head .qp-command { color: #fff; border-color: #83aff4; background: #174eb0; }
.qp-command svg { width: 15px; height: 15px; flex: none; stroke-width: 1.8; }
.qp-shell .qp-command.qp-strong { color: white; background: var(--price); border-color: var(--price); }
.qp-shell :is(summary,a,button):focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; }
.qp-head :is(button,a):focus-visible { outline-color: #a5f0ff; outline-offset: 2px; }
.qp-shell button:disabled { opacity: .55; cursor: default; }
.qp-cap { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px var(--gutter); color: var(--sub); font: 600 12px/1.5 var(--qp-ui); letter-spacing: .05em; background: #f1f6ff; border-bottom: 1px solid var(--line); }
.qp-cap span:last-child { margin-right: 28px; }
.qp-row { display: block; position: relative; margin: 0; padding-inline: var(--gutter); background: white; }
.qp-row + .qp-row::before { content: ""; position: absolute; inset: 0 var(--gutter) auto; height: 1px; background: var(--line); pointer-events: none; }
.qp-row > :is(summary,.qp-static) { display: grid; grid-template-columns: 29px minmax(0,1fr) 40px max-content 16px; align-items: center; gap: 14px; min-height: 85px; padding: 14px 0; list-style: none; }
.qp-shell summary { cursor: pointer; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
.qp-shell summary::-webkit-details-marker { display: none; }
.qp-row > summary:focus-visible { outline-offset: 0; border-radius: 6px; }
.qp-index { justify-self: start; text-align: center; min-width: 24px; padding: 4px 2px; border-radius: 5px; font: 500 12px/1.25 var(--qp-data); letter-spacing: .025em; color: var(--muted); font-variant-numeric: tabular-nums; }
.qp-q { color: var(--ink); font: 600 clamp(15px,1.65cqw,18px)/1.55 var(--qp-ui); overflow-wrap: anywhere; text-wrap: pretty; }
.qp-fingerprint { justify-content: center; } .qp-fingerprint svg { width: 34px; height: 20px; display: block; }
.qp-amt { justify-content: flex-end; gap: 8px; min-width: clamp(162px,18cqw,201px); line-height: 1.28; flex-wrap: wrap; }
.qp-cash, .qp-dial strong, .qp-facts b { font-family: var(--qp-data); font-variant-numeric: lining-nums tabular-nums; }
.qp-cash { font-family: var(--qp-figures); color: var(--price); font-size: clamp(19px,2.26cqw,26px); font-weight: 650; line-height: 1.18; letter-spacing: -.022em; white-space: nowrap; }
.qp-symbol { font-size: .7em; font-weight: 500; margin-right: .13em; } .qp-dash { font-size: .72em; color: #526e9b; margin-inline: .22em; vertical-align: .05em; }
.qp-figure { display: flex; flex-direction: column; align-items: flex-end; gap: 7px; }
.qp-band { display: block; width: 104px; height: 3px; position: relative; overflow: hidden; border-radius: 4px; background: #e6edf7; }
.qp-band :is(i,b) { position: absolute; inset: 0 auto 0 0; border-radius: inherit; } .qp-band i { background: #91bfff; } .qp-band b { background: var(--blue); }
.qp-amt:has(.qp-kind) .qp-band i { background: #c6beff; } .qp-amt:has(.qp-kind) .qp-band b { background: var(--i); }
.qp-kind { justify-content: center; padding: 2px 6px; border-radius: 5px; background: #efedff; color: #523ab2; font: 600 11px/1.45 var(--qp-ui); white-space: nowrap; }
.qp-arrow { display: block; width: 14px; height: 14px; color: #587293; transition: transform 160ms var(--ease); }
.qp-row[open] > summary .qp-arrow, .qp-factor[open] > summary .qp-arrow { transform: rotate(180deg); color: var(--price); }
.qp-row[open] { background: #f8fbff; }
.qp-row[open] > summary .qp-index { background: #deebff; color: #18499e; } .qp-row[open] > summary .qp-q { color: #163f88; }
.qp-evidence { display: flow-root; }
.qp-detail { display: grid; grid-template-columns: minmax(116px,.7fr) minmax(0,3fr); gap: clamp(12px,2.2cqw,25px); padding: 16px clamp(13px,2cqw,24px); margin: 0 0 20px 43px; background: white; border: 1px solid #d8e5f6; border-radius: 12px; }
.qp-section-label { font: 600 13px/1.4 var(--qp-ui); color: var(--sub); }
.qp-score { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 9px; }
.qp-dial { display: grid; place-items: center; position: relative; width: 84px; height: 84px; }
.qp-dial svg { position: absolute; inset: 0; width: 100%; height: 100%; transform: rotate(-90deg); }
.qp-dial strong { font-size: 30px; line-height: 1; font-weight: 600; color: #144aa8; text-align: center; letter-spacing: -.03em; }
.qp-dial small { display: block; margin-top: 3px; color: var(--muted); font-size: 10px; letter-spacing: 0; font-weight: 500; }
.qp-factors { min-width: 0; }
.qp-factor { --axis: var(--r); --axis-ink: var(--r-ink); border-bottom: 1px solid var(--line); }
.qp-factor[data-k=I] { --axis: var(--i); --axis-ink: var(--i-ink); } .qp-factor[data-k=E] { --axis: var(--e); --axis-ink: var(--e-ink); }
.qp-factor[data-k=C] { --axis: var(--c); --axis-ink: var(--c-ink); } .qp-factor[data-k=G] { --axis: var(--g); --axis-ink: var(--g-ink); }
.qp-factor > summary { display: grid; align-items: center; grid-template-columns: minmax(88px,.85fr) 78px minmax(110px,1.8fr) 12px; gap: 9px; list-style: none; min-height: 42px; padding: 5px 0; font-size: 13px; border-radius: 4px; }
.qp-factor b { color: var(--ink); font-weight: 600; font-size: 13px; }
.qp-factor b small { color: var(--muted); margin-left: 4px; font: 400 11px/1.4 var(--qp-data); }
.qp-steps { gap: 3px; } .qp-steps small { margin-left: 2px; color: var(--muted); font: 400 10px/1.4 var(--qp-data); }
.qp-steps i { display: block; width: 10px; height: 6px; border-radius: 2px; background: var(--track); } .qp-steps i.on { background: var(--axis); }
.qp-anchor { color: var(--sub); line-height: 1.5; overflow-wrap: anywhere; }
.qp-factor .qp-arrow { width: 11px; height: 11px; } .qp-factor[open] > summary b { color: var(--axis-ink); }
.qp-ladder { display: grid; grid-template-columns: repeat(auto-fit,minmax(105px,1fr)); gap: 5px; list-style: none; padding: 4px 0 10px; }
.qp-ladder li { font-size: 12px; color: var(--sub); border: 1px solid var(--line); background: white; border-radius: 6px; padding: 6px 8px; overflow-wrap: anywhere; }
.qp-ladder strong { display: block; margin-bottom: 2px; font-size: 12px; color: var(--muted); }
.qp-ladder li.current { border-color: var(--axis); background: var(--ice); background: color-mix(in srgb,var(--axis) 7%,white); color: var(--ink); }
.qp-ladder li.current strong { color: var(--axis-ink); }
.qp-method { font-size: 12px; color: var(--muted); margin-top: 7px; }
.qp-trial-info,.qp-facts { display: flex; gap: 12px 28px; align-items: baseline; flex-wrap: wrap; }
.qp-trial-info { margin: 0 0 20px 43px; padding: 14px 18px; border-radius: 8px; background: #f2f0ff; }
.qp-facts span { font-size: 13px; color: var(--sub); } .qp-facts b { margin-left: 6px; font-size: 16px; color: var(--i-ink); }
.qp-zero { justify-content: center; min-height: 156px; padding: 24px; color: var(--muted); }
.qp-actions { display: flex; justify-content: flex-end; gap: 12px; padding: 12px var(--gutter); border-top: 1px solid var(--line); }
.qp-alert { margin: 10px var(--gutter); color: #a0244c; }
.qp-visually-hidden { position: absolute; clip-path: inset(50%); height: 1px; width: 1px; padding: 0; overflow: hidden; white-space: nowrap; }
@media (hover:hover) {
  .qp-row:has(> summary:hover):not([open]) { background: #f5f9ff; }
  .qp-row > summary:hover .qp-q, .qp-row > summary:hover .qp-arrow { color: var(--price); }
  .qp-factor > summary:hover b { color: var(--axis-ink); } .qp-factor > summary:hover { background: var(--ice); }
  .qp-shell .qp-command:not(:disabled):hover { border-color: #739edf; background: #f1f6ff; }
  .qp-head .qp-command:not(:disabled):hover { border-color: #e2efff; background: #134293; }
  .qp-shell .qp-command.qp-strong:hover { background: #164bb2; }
  .qp-switch button:not(:disabled):not([aria-pressed=true]):hover { color: white; text-decoration: underline; text-underline-offset: .25em; }
}
.qp-command:not(:disabled):active { transform: translateY(1px); }
@container price (max-width:760px) {
  .qp-head { gap: 12px; padding-block: 20px; }
  .qp-sign { width: 39px; height: 39px; } .qp-brandbox { gap: 11px; }
  .qp-row > :is(summary,.qp-static) { grid-template-columns: 24px minmax(0,1fr) max-content 14px; gap: 10px; }
  .qp-fingerprint { display: none; } .qp-amt { min-width: 0; } .qp-detail { margin-left: 0; }
  .qp-factor > summary { grid-template-columns: minmax(83px,.85fr) 69px minmax(82px,1.35fr) 11px; gap: 6px; }
}
@container price (max-width:520px) {
  .qp-head { align-items: flex-start; } .qp-head::before { left: 52%; width: 60%; } .qp-head::after { left: 60%; width: 44%; }
  .qp-tools { width: 100%; gap: 6px; } .qp-tools .qp-switch { margin-right: auto; }
  .qp-switch button { padding-inline: 6px; min-height: 44px; } .qp-tools .qp-command { min-height: 44px; padding-inline: 8px; }
  .qp-cap span:last-child { margin-right: 0; }
  .qp-row > :is(summary,.qp-static) { min-height: 86px; grid-template-columns: 20px minmax(0,1fr) 16px; grid-template-areas: "num q arrow" ". money money"; gap: 5px 8px; }
  .qp-index { grid-area: num; min-width: 20px; align-self: start; } .qp-q { grid-area: q; } .qp-row > summary > .qp-arrow { grid-area: arrow; }
  .qp-amt { grid-area: money; justify-content: flex-start; } .qp-cash { font-size: 21px; } .qp-figure { align-items: flex-start; gap: 5px; } .qp-band { width: 82px; }
  .qp-detail { grid-template-columns: 1fr; margin: 0 0 14px; padding: 12px; gap: 5px; }
  .qp-score { flex-direction: row; justify-content: space-between; border-bottom: 1px solid var(--line); padding-bottom: 8px; }
  .qp-dial { width: 53px; height: 53px; } .qp-dial strong { font-size: 19px; } .qp-dial small { font-size: 9px; margin-top: 1px; }
  .qp-factor > summary { min-height: 46px; grid-template-columns: minmax(54px,.85fr) 53px minmax(48px,1.2fr) 11px; gap: 5px; }
  .qp-steps { gap: 2px; } .qp-steps i { width: 7px; height: 6px; } .qp-factor b small { display: block; margin: 0; }
  .qp-trial-info { margin-left: 0; } .qp-tag { font-size: 11px; }
}
@container price (max-width:340px) {
  .qp-tools { gap: 5px; } .qp-switch button { font-size: 12px; padding-inline: 4px; }
  .qp-tools .qp-command { font-size: 12px; gap: 4px; padding-inline: 4px; }
}
@media (prefers-reduced-motion:reduce) {
  .qp-shell *, .qp-shell *::before { transition: none !important; } .qp-command:not(:disabled):active { transform: none; }
}
@media (forced-colors:active) {
  .qp-head::before,.qp-head::after,.qp-switch::before { display: none; }
  .qp-switch button[aria-pressed=true],.qp-ladder li.current { outline: 2px solid Highlight; outline-offset: -3px; }
  .qp-row[open] > summary .qp-q { text-decoration: underline; } .qp-dial circle:last-child { stroke: Highlight; }
}
@media print {
  .qp-shell { max-width: none; } .qp-paper { border: 0; box-shadow: none; }
  .qp-head,.qp-row[open] { color: black; background: white; } .qp-head::before,.qp-head::after,.qp-sign,.qp-tools,.qp-actions,.qp-arrow { display: none !important; }
  .qp-nameplate h1,.qp-brandbox p,.qp-tag,.qp-cash,.qp-kind,.qp-dash { color: #172944; } .qp-tag { border-color: #aab9cd; background: white; }
  .qp-row { break-inside: avoid; } .qp-cap,.qp-band,.qp-kind { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .qp-evidence,.qp-detail,.qp-trial-info { display: none !important; }
}
`
