# Tako agent notes

Before claiming a server or conversation change works, follow
[`docs/verification/README.md`](docs/verification/README.md). Always launch an
isolated fixture; never verify mutations against the user's live app or data.

## Comments

Write a comment only for what the code cannot say:

- a license or attribution notice;
- a fact forced by something outside this code (a vendor, CLI, OS, browser,
  Electron or protocol behaviour), with its version when it has one;
- the doc comment of a public contract: the wire types in `packages/shared/`, the
  driver interface, the preload bridge, `config.json` fields people edit;
- a link to an upstream issue;
- a security invariant or a known open risk.

Do not narrate what the next line does, restate a name, record history ("used
to", "no longer", PR or issue numbers, plan or slice names: git has it), point
at other files, draw banners or leave commented-out code. When our own code
needs a paragraph to explain a surprise, change the code instead: a better
name, a type, an extracted function, one shared helper. A rule ("never X",
"must match Y") belongs in a type, a test or a lint rule. Never suppress a lint
rule that guards correctness; fix the code.

## Rules and what enforces them

| Rule | Enforced by |
|---|---|
| A test asserts what a caller gets: no markup or class-name assertions, no reads of source text, no fakes of React or of our own modules, no spies on our own code | `scripts/testing/test-pattern-ratchet.test.ts` |
| Every way a person can change the app (a server address with its method, a bot's saved field, a setting, a desktop or phone function, a saved choice, a live connection, a menu item, a typed command) says what a bot does about it: an Action, a bot tool, a place the person goes to, or why it is not a person's | `apps/server/testing/ways-in/ways-in.test.ts`, `apps/server/ways-in-page.test.ts`; a bot's fields also by the type of `apps/server/device-move/bot-fields.ts` |
| The list of open gaps, `apps/server/testing/ways-in/open-gaps.json`, only gets shorter | `apps/server/testing/ways-in/ways-in.test.ts` |
| An Action that needs the person names a place from the closed list | The type `DoneIn` in `packages/shared/ways-in.ts` |
| The page saves a choice only through `apps/web/src/lib/saved.ts` or `saved-databases.ts`, and only `apps/mobile/src/native-platform.ts` talks to the phone | `no-restricted-globals`, `no-restricted-properties`, `no-restricted-imports` and `typescript/no-restricted-types` in `vite.config.ts` |
| Every Action, bot tool, app tool, browser tool, computer command, kind of chat message and asking card has a row in the one table, `packages/shared/action-kinds.ts`, that says whether it asks and what stays in the chat; a row nothing uses goes | The types in `apps/server/action-catalog/action.ts` and `packages/shared/kinds-of.ts`; `apps/server/action-catalog/kinds.test.ts` |
| Every Action that changes something names the label of its button, switch or menu row, or why it has none, and a search for those words shows it in the first five | `apps/server/action-catalog/labels.test.ts` |
| A name the app had before Tako stands only where `ALLOWED` in `scripts/old-names.mjs` says why (a licence, history, another project's address) | `scripts/testing/old-names.test.ts` |

More specific `AGENTS.md` files override this note within their directories.
