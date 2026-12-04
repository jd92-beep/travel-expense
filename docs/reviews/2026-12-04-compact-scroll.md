# Compact 0.39.5 scroll measurements

The multi-day calendar spent less time running JavaScript during a pan. The single-day timeline retained fewer compositor layers after its entrance animations. The measured 95th-percentile frame intervals were similar on both builds.

## Workloads

Local production builds used the same fixtures, a 390 × 844 Chromium viewport, normal motion, and a fresh browser context per run. Browser sessions had no access to a cloud backend. Each calendar pair panned 800 px across 14 days and 112 scheduled activities. All ten pans at each CPU rate finished at the same date range. The touch fixture had 24 stops, scrolled approximately 2,200 px down and returned to the top. Frame intervals come from animation-frame callbacks. These samples do not measure touch-to-display latency on a physical phone.

## Five paired calendar runs

Times are milliseconds. The paired values for each metric are in execution order. CPU ×4 is Chromium CPU throttling on the same computer.

| CPU | Build | JavaScript | Renderer task time | p95 frame interval | Sampled changes to one event button’s React props |
|---|---|---|---|---|---|
| ×1 | 0.39.4 | 100, 98, 97, 97, 91 | 153, 151, 148, 150, 147 | 26.3, 26.2, 25.6, 26.2, 25.9 | 73, 71, 74, 70, 75 |
| ×1 | 0.39.5 | 17, 18, 20, 17, 18 | 67, 67, 76, 68, 69 | 26.3, 26.2, 26, 26, 28.1 | 0, 0, 0, 0, 0 |
| ×4 | 0.39.4 | 271, 312, 330, 311, 294 | 416, 451, 512, 482, 443 | 26.2, 26.1, 26.1, 26.1, 26.1 | 73, 74, 74, 74, 78 |
| ×4 | 0.39.5 | 58, 29, 29, 56, 62 | 212, 132, 127, 238, 246 | 26, 26.1, 25.6, 26.1, 26.1 | 0, 0, 0, 0, 0 |

## Five paired vertical touch runs

| Build | p95 frame interval (ms) | Maximum travel (px) |
|---|---|---|
| 0.39.4 | 26.2, 26.1, 26.1, 26.1, 26.2 | 2202, 2199, 2205, 2202, 2173 |
| 0.39.5 | 26.2, 26.2, 26.1, 26.2, 26.1 | 2193, 2201, 2202, 2202, 2202 |

## Code and rendering

The 24-stop diagnostic measured 89 Chromium compositor layers before the change and 15 afterwards. Completed stop-card entrance animations dropped from 24 to zero. The entrance still plays. This diagnostic used the Pocket Planner theme.

The Compact src directory contained 49,363 physical TS, TSX and CSS lines in the 0.39.4 release and 48,273 in the candidate. The count includes blank lines and excludes generated output, test code, dependencies and other clients. Two unreachable components, unused selectors and unused keyframes accounted for most of the reduction. The two new benchmark scripts add 187 lines outside src. The planner test fixture also adds five lines to make its date deterministic. Counting production source, benchmarks and test fixture changes together gives a net reduction of 898 code lines.

## Reproduce

Build baseline commit `aca85c599b22809edb57c8cf89a66c29b23599fc` and the candidate with the same Node and Chromium versions. Use `COMPACT_SMOKE_SAFE_MODE=1` and serve both Vite builds on loopback with a base path matching each URL. From app-compact run the following commands with the two build URLs. Node was 22.22.3 and Playwright was 1.59.1.

```sh
SCROLL_INPUT=touch node scripts/scroll-benchmark.cjs "$baseline_url" "$candidate_url"
node scripts/calendar-scroll-benchmark.mjs "$baseline_url" "$candidate_url"
COMPACT_BENCH_CPU_RATE=4 node scripts/calendar-scroll-benchmark.mjs "$baseline_url" "$candidate_url"
```

## Regression checks

The complete local browser matrix passed with 262 cases in local mode and 67 in simulated cloud mode. The runner skipped seven and one cases respectively under the mode-specific conditions. Four planner checks originally depended on the host date and opened day two instead of day one on December 4. Fixing the fixture clock to the first day restored the expected test precondition. All four passed in isolation and again in the full run. The production build, TypeScript check, secret scan and Compact property suites passed, including 4,200 generated cases for 42 historical properties.
