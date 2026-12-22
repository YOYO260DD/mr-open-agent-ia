// Full screen (showcase/jarvis/sidebar.js): the side panel with game mode on, Jarvis off the screen with it off. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const load = () => {
  const el = { style: {}, setAttribute() {} };
  const agent = { fixed: true, visible: true, shown: 0, show() { this.shown++; this.visible = true; } };
  const Jarvis = { safe: {}, ink: { toLocal: (r) => r, sidebarChanged() {} }, tiles: [{ creature: { agent } }] };
  let tick;
  vm.runInNewContext(fs.readFileSync(new URL('../../../jarvis/sidebar.js', import.meta.url), 'utf8'), {
    window: { Jarvis }, innerWidth: 1366, innerHeight: 767, setInterval: (f) => { tick = f; }, addEventListener() {},
    document: { createElement: () => el, body: { prepend() {} }, documentElement: { classList: { toggle() {} } } },
  });
  return { S: Jarvis.sidebar, Jarvis, agent, el, tick: () => tick() };
};
const FULL = [0, 0, 1366, 768], MAXIMISED = [0, 0, 1366, 728];

// Game mode off: never a panel; Jarvis is away while a window fills the screen, and back at its spot after.
{
  const { S, agent, el, tick } = load();
  for (let i = 0; i < 3; i++) S.front({ rect: FULL, enabled: false });
  tick();
  assert.equal(S.on, false); assert.equal(S.dock(), null); assert.equal(el.style.opacity, '0', 'no dark band');
  assert.equal(S.away, true);
  agent.visible = false; // agent.js hid it
  S.front({ rect: MAXIMISED, enabled: false });
  assert.equal(S.away, false, 'a maximised window leaves the taskbar: not full screen');
  assert.equal(agent.shown, 1);
  S.front({ rect: MAXIMISED, enabled: false });
  assert.equal(agent.shown, 1, 'shown once');
  S.front({ rect: null, enabled: false });
  assert.equal(S.away, false, 'no window known: it stays');
}
// Not placed for good ("fixe" off): nothing brings it back uncalled.
{
  const { S, agent } = load();
  agent.fixed = agent.visible = false;
  S.front({ rect: FULL, enabled: false }); S.front({ rect: null, enabled: false });
  assert.equal(agent.shown, 0);
}
// Game mode on: the panel after two readings, as before, and Jarvis isn't sent away.
{
  const { S } = load();
  S.front({ rect: FULL, enabled: true }); assert.equal(S.on, false);
  S.front({ rect: FULL, enabled: true }); assert.equal(S.on, true); assert.equal(S.away, false);
  S.front({ rect: FULL, enabled: false }); assert.equal(S.on, false); assert.equal(S.away, true, 'switched off meanwhile');
}
console.log('full screen: ok');
