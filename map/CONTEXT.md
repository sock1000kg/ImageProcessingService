# Map Contract

One job: keep a compact, verified graph of RedactFunnel so any agent can orient in two hops and check change impact before editing.

## How to walk

1. Start at [AGENTS.md](AGENTS.md) for name collisions and top-level routing.
2. Open at most one hub ([objects/CONTEXT.md](objects/CONTEXT.md) or [effects/CONTEXT.md](effects/CONTEXT.md)) and the specific cards for the entities you plan to touch.
3. Follow `See` links straight to source code before editing. Never slurp all cards at once.

## How to update

1. Copy a starter from `_templates/object.md` or `_templates/process.md`; follow [_meta/schema.md](_meta/schema.md).
2. Cite `path:line` against live code. Mark `status: verified` only with `verified_at` (date) and `verified_ref` (branch/commit).
3. Rebuild cluster indexes after adding or editing cards:
   - `python3 -I map/_tools/index.py map/objects/data`
   - `python3 -I map/_tools/index.py map/objects/contracts`
   - `python3 -I map/_tools/index.py map/objects/runtime`
   - `python3 -I map/_tools/index.py map/processes`
4. Verify every relative link resolves:
   - `python3 -I map/_tools/links.py map`

## Check

`python3 -I map/_tools/links.py map` exits 0 with zero broken links, and every `verified` card cites live `path:line`.
