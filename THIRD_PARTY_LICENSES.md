# Third-party licenses

Skillz Vault's own source code is licensed under [GPL-3.0-only](LICENSE).
Third-party components retain their respective licenses.

## Application components in both editions

- **Interface fonts** — Onest, Noto Sans JP and Noto Sans SC. SIL Open Font License 1.1.
- **Application name reference** — factual application names from Microsoft's WinGet manifests (MIT), with selected aliases from Wikidata structured data (CC0 1.0).
- **Application dependencies** — the Windows/Rust and web interface components.
- **Author profile icons** — [Bootstrap Icons 1.13.1](https://github.com/twbs/icons/tree/v1.13.1) (MIT).

See [the complete application license and notice texts](THIRD_PARTY_DEPENDENCIES.txt).
Both portable EXEs embed these texts and display them in Settings under Third-party licenses.

### Microsoft Edge WebView2

Both Windows x64 editions use the precompiled `WebView2LoaderStatic.lib` from
[Microsoft.Web.WebView2 SDK 1.0.3650.58](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3650.58).
The loader is statically linked through `webview2-com-sys` 0.38.2 under the
SDK's BSD 3-Clause terms. Microsoft's original `LICENSE.txt` and `NOTICE.txt`
are reproduced in the complete notices and embedded in both EXEs.

The [WebView2 Evergreen Runtime](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)
is a separately installed prerequisite for the app.

## Starter skill sources

The starter edition contains 1,653 skills from 78 upstream repositories.
This inventory comes from the shipped library's manifest. The EXE also carries
each skill's upstream license and notice files, plus its original repository,
path and archive revision in the skill's `_upstream/source.json`.
The starter edition displays the sources and full upstream texts in Settings.
The upstream license and notice files travel with the skill on installation.
The packaged copies of `frontend-ui-dark-ts` and `design-taste-frontend` omit
the Segoe UI, Archivo, Fraunces and Hanken Grotesk font files. Their
`_upstream/skillz-vault-redistribution.txt` files describe how the affected
instructions and examples use installed fonts and fallbacks.

| Upstream repository | MIT | Apache-2.0 | Total |
| --- | ---: | ---: | ---: |
| [addyosmani/web-quality-skills](https://github.com/addyosmani/web-quality-skills) | 6 | — | 6 |
| [affaan-m/everything-claude-code](https://github.com/affaan-m/everything-claude-code) | 28 | — | 28 |
| [AgriciDaniel/claude-seo](https://github.com/AgriciDaniel/claude-seo) | 25 | — | 25 |
| [antfu/skills](https://github.com/antfu/skills) | 17 | — | 17 |
| [anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins) | — | 150 | 150 |
| [anthropics/skills](https://github.com/anthropics/skills) | — | 11 | 11 |
| [antvis/chart-visualization-skills](https://github.com/antvis/chart-visualization-skills) | 2 | — | 2 |
| [apollographql/skills](https://github.com/apollographql/skills) | 13 | — | 13 |
| [auth0/agent-skills](https://github.com/auth0/agent-skills) | — | 3 | 3 |
| [AvdLee/SwiftUI-Agent-Skill](https://github.com/AvdLee/SwiftUI-Agent-Skill) | 1 | — | 1 |
| [brave/brave-search-skills](https://github.com/brave/brave-search-skills) | 11 | — | 11 |
| [browserbase/skills](https://github.com/browserbase/skills) | 7 | — | 7 |
| [bytedance/deer-flow](https://github.com/bytedance/deer-flow) | 1 | 1 | 2 |
| [callstackincubator/agent-skills](https://github.com/callstackincubator/agent-skills) | 3 | — | 3 |
| [capawesome-team/skills](https://github.com/capawesome-team/skills) | 1 | — | 1 |
| [clickhouse/agent-skills](https://github.com/clickhouse/agent-skills) | — | 6 | 6 |
| [cloudflare/skills](https://github.com/cloudflare/skills) | — | 8 | 8 |
| [coderabbitai/skills](https://github.com/coderabbitai/skills) | 2 | — | 2 |
| [coreyhaines31/marketingskills](https://github.com/coreyhaines31/marketingskills) | 14 | — | 14 |
| [cypress-io/ai-toolkit](https://github.com/cypress-io/ai-toolkit) | 3 | — | 3 |
| [czlonkowski/n8n-skills](https://github.com/czlonkowski/n8n-skills) | 7 | — | 7 |
| [datadog-labs/agent-skills](https://github.com/datadog-labs/agent-skills) | 5 | — | 5 |
| [duckdb/duckdb-skills](https://github.com/duckdb/duckdb-skills) | 6 | — | 6 |
| [efremidze/swift-patterns-skill](https://github.com/efremidze/swift-patterns-skill) | 1 | — | 1 |
| [expo/skills](https://github.com/expo/skills) | 9 | — | 9 |
| [firebase/agent-skills](https://github.com/firebase/agent-skills) | — | 7 | 7 |
| [garrytan/gstack](https://github.com/garrytan/gstack) | 26 | — | 26 |
| [getsentry/sentry-for-ai](https://github.com/getsentry/sentry-for-ai) | 28 | — | 28 |
| [github/awesome-copilot](https://github.com/github/awesome-copilot) | 269 | 1 | 270 |
| [giuseppe-trisciuoglio/developer-kit](https://github.com/giuseppe-trisciuoglio/developer-kit) | 42 | — | 42 |
| [google-gemini/gemini-skills](https://github.com/google-gemini/gemini-skills) | — | 3 | 3 |
| [google-labs-code/stitch-skills](https://github.com/google-labs-code/stitch-skills) | — | 13 | 13 |
| [google/skills](https://github.com/google/skills) | — | 19 | 19 |
| [googleworkspace/cli](https://github.com/googleworkspace/cli) | — | 17 | 17 |
| [greensock/gsap-skills](https://github.com/greensock/gsap-skills) | 8 | — | 8 |
| [heygen-com/hyperframes](https://github.com/heygen-com/hyperframes) | — | 15 | 15 |
| [huggingface/skills](https://github.com/huggingface/skills) | — | 2 | 2 |
| [jeffallan/claude-skills](https://github.com/jeffallan/claude-skills) | 66 | — | 66 |
| [Kappaemme-git/codex-bug-reproducer](https://github.com/Kappaemme-git/codex-bug-reproducer) | 1 | — | 1 |
| [kepano/obsidian-skills](https://github.com/kepano/obsidian-skills) | 5 | — | 5 |
| [kostja94/marketing-skills](https://github.com/kostja94/marketing-skills) | 172 | — | 172 |
| [larksuite/cli](https://github.com/larksuite/cli) | 26 | — | 26 |
| [leonxlnx/taste-skill](https://github.com/leonxlnx/taste-skill) | 11 | — | 11 |
| [makenotion/notion-cookbook](https://github.com/makenotion/notion-cookbook) | 4 | — | 4 |
| [mattpocock/skills](https://github.com/mattpocock/skills) | 20 | — | 20 |
| [microsoft/azure-skills](https://github.com/microsoft/azure-skills) | 27 | — | 27 |
| [microsoft/skills](https://github.com/microsoft/skills) | 124 | — | 124 |
| [MiniMax-AI/skills](https://github.com/MiniMax-AI/skills) | 10 | — | 10 |
| [mongodb/agent-skills](https://github.com/mongodb/agent-skills) | — | 6 | 6 |
| [muratcankoylan/Agent-Skills-for-Context-Engineering](https://github.com/muratcankoylan/Agent-Skills-for-Context-Engineering) | 8 | — | 8 |
| [neondatabase/agent-skills](https://github.com/neondatabase/agent-skills) | — | 3 | 3 |
| [netlify/context-and-tools](https://github.com/netlify/context-and-tools) | 11 | — | 11 |
| [obra/superpowers](https://github.com/obra/superpowers) | 12 | — | 12 |
| [openai/codex](https://github.com/openai/codex) | — | 14 | 14 |
| [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc) | — | 3 | 3 |
| [openai/openai-agents-js](https://github.com/openai/openai-agents-js) | 13 | — | 13 |
| [openai/openai-agents-python](https://github.com/openai/openai-agents-python) | 12 | — | 12 |
| [openai/skills](https://github.com/openai/skills) | 5 | 22 | 27 |
| [openai/symphony](https://github.com/openai/symphony) | — | 6 | 6 |
| [oso95/scroll-world](https://github.com/oso95/scroll-world) | 1 | — | 1 |
| [phuryn/pm-skills](https://github.com/phuryn/pm-skills) | 65 | — | 65 |
| [prowler-cloud/prowler](https://github.com/prowler-cloud/prowler) | — | 1 | 1 |
| [refoundai/lenny-skills](https://github.com/refoundai/lenny-skills) | 86 | — | 86 |
| [resend/resend-skills](https://github.com/resend/resend-skills) | 5 | — | 5 |
| [samber/cc-skills-golang](https://github.com/samber/cc-skills-golang) | 42 | — | 42 |
| [sanity-io/agent-toolkit](https://github.com/sanity-io/agent-toolkit) | 4 | — | 4 |
| [sanjay3290/ai-skills](https://github.com/sanjay3290/ai-skills) | — | 3 | 3 |
| [shadcn/ui](https://github.com/shadcn/ui) | 1 | — | 1 |
| [softaworks/agent-toolkit](https://github.com/softaworks/agent-toolkit) | 1 | — | 1 |
| [software-mansion/argent](https://github.com/software-mansion/argent) | — | 1 | 1 |
| [stripe/ai](https://github.com/stripe/ai) | 2 | — | 2 |
| [supabase/agent-skills](https://github.com/supabase/agent-skills) | 2 | — | 2 |
| [typefully/agent-skills](https://github.com/typefully/agent-skills) | 1 | — | 1 |
| [veniceai/skills](https://github.com/veniceai/skills) | 19 | — | 19 |
| [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser) | — | 1 | 1 |
| [VoltAgent/skills](https://github.com/VoltAgent/skills) | 4 | — | 4 |
| [wshobson/agents](https://github.com/wshobson/agents) | 39 | — | 39 |
| [xixu-me/skills](https://github.com/xixu-me/skills) | 3 | — | 3 |
| **Total** | **1,337** | **316** | **1,653** |
