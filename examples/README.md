# Fixture scenarios

Seven miniature project-management apps used to test UserZero (spec §23),
served by `tests/fixtures/server.ts`. Each contains exactly one honest
defect — nothing in the rendered page announces which scenario it is.

| Fixture | Scenario | Expected status |
|---|---|---|
| `a` | Healthy flow | PASS |
| `b` | Hidden backend validation (silent 422) | FAIL or PASS_WITH_FRICTION |
| `c` | Dead interaction (no handler wired) | FAIL or STALLED |
| `d` | Recoverable form validation | PASS or PASS_WITH_FRICTION |
| `e` | Inscrutable UI (unlabelled icon control) | STALLED |
| `f` | Environment failure (server vanishes) | INCONCLUSIVE |
| `g` | Third-party block (unreachable identity provider) | BLOCKED |

The acceptance table lives in `tests/fixtures/expectations.ts`.

## Running one by hand

```ts
import { startFixture } from "../tests/fixtures/server.js";

const fixture = await startFixture("b"); // any of a-g
console.log(fixture.url);
// ... point UserZero at fixture.url, goal "Create my first project" ...
await fixture.close();
```

Or from a scratch script with `tsx`:

```bash
npx tsx -e "
import { startFixture } from './tests/fixtures/server.js';
const f = await startFixture('e');
console.log(f.url);
"
```

Then run UserZero against that URL with the goal `Create my first project`.
Port is OS-assigned by default; pass a second argument to `startFixture` to
pin one.
