import assert from 'node:assert/strict';
import { openMapExternal, safeExternalUrl } from '../src/lib/domain';

const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const platforms = ['desktop', 'android', 'ios', 'ipad-pwa'];
let deferred: Array<() => void> = [];
let launched: URL[] = [];
let standalone = false;
const define = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { value, configurable: true });
define('document', {
  hidden: false,
  body: { appendChild() {}, removeChild() {} },
  createElement: () => ({ href: '', rel: '', target: '', click() { launched.push(new URL(this.href)); }, remove() {} }),
});
define('window', {
  location: { origin: 'https://fixture.invalid', set href(value: string) { launched.push(new URL(value)); }, assign(value: string) { launched.push(new URL(value)); } },
  matchMedia: () => ({ matches: standalone }),
  open: (value: string) => launched.push(new URL(value)),
});
const nativeTimer = globalThis.setTimeout;
define('setTimeout', (callback: () => void) => { deferred.push(callback); return 1; });
let cases = 0;
try {
  for (const platform of platforms) {
    standalone = platform === 'ipad-pwa';
    define('navigator', {
      userAgent: platform === 'android' ? 'Android' : platform === 'ios' ? 'iPhone' : 'Desktop',
      platform: standalone ? 'MacIntel' : '', maxTouchPoints: standalone ? 5 : 0,
    });
    const queries = ['魚市場', 'Hill & Road #1', 'A + B', '旅程/1?x=2', '南館; west', 'bus (east)', 'Trail 50%'];
    for (const [i, query] of queries.entries()) {
      const id = String(i + 1);
      for (const raw of [undefined, 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(query + ' ' + id)]) {
        launched = []; deferred = [];
        openMapExternal(raw, query, id);
        for (const callback of deferred) callback();
        assert.equal(launched.length, 1, platform + ' opens exactly one destination');
        const url = launched[0];
        assert.equal(url.protocol, platform === 'android' ? 'intent:' : 'https:');
        const apple = platform === 'ios' || standalone;
        assert.equal(url.hostname, apple ? 'maps.apple.com' : 'www.google.com');
        assert.equal(url.searchParams.get(apple ? 'q' : 'query'), query + ' ' + id);
        cases++;
      }
    }
    const direct = 'https://www.google.com/maps/dir/?api=1&destination=Main+Station';
    launched = []; deferred = [];
    openMapExternal(direct, 'Station');
    for (const callback of deferred) callback();
    assert.equal(launched.length, 1);
    assert.equal(launched[0].href, direct);
    assert.equal(safeExternalUrl('https://example.invalid/unknown', direct), direct);
    for (const bad of ['https://www.google.com/url?url=https://fixture.invalid', 'https://maps.google.com/other',
      'https://www.google.com/maps-other', 'https://guest@www.google.com/maps/', 'https://www.google.com:8888/maps/']) {
      assert.equal(safeExternalUrl(bad, direct), direct);
    }
    const branch = 'https://www.google.com/maps/search/?api=1&query=Fixture&query_place_id=FixtureBranch';
    launched = [];
    openMapExternal(branch, 'Fixture');
    assert.equal(launched[0].href, branch, 'a confirmed branch must not degrade to a generic mobile search');
  }
  console.log(cases + ' single-launch map properties passed on four simulated browser profiles');
} finally {
  define('setTimeout', nativeTimer);
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  Reflect.deleteProperty(globalThis, 'window');
  Reflect.deleteProperty(globalThis, 'document');
}
