<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/logo-light.svg">
    <img src="public/logo.svg" width="144" alt="Skillz Vault logo">
  </picture>
</p>

<h1 align="center">One place for your AI agent skills</h1>

<p align="center">
  Skills are instructions your agent can reuse, like how to review a UI or test a signup flow.
</p>

<p align="center">
  <strong><a href="#quick-setup-with-a-coding-agent">Set up with an agent ↓</a></strong> &nbsp;·&nbsp;
  <a href="#get-the-app">Download manually</a> &nbsp;·&nbsp;
  <a href="#screenshots">See the app</a>
</p>

<p align="center"><sub>Windows 10/11 x64 · Free · Portable · Works offline</sub></p>

## What Skillz Vault does

- **Organize skills for each agent.** Choose which skills to enable in Codex, Claude Code, Cursor, and other agents.
- **Find the right skill fast.** Search by task or filter by tag or app. Add notes and mark useful skills as favorites.
- **Explore 1,600+ ready-to-use skills.** The starter edition comes with a library whose skill descriptions are available in multiple languages.
- **Build and edit your own skills.** Create a skill from scratch or import one, edit its instructions, and preview it as you work.
- **Use the app in your language.** Choose English, Russian, Japanese, Simplified Chinese, German, French, or Spanish.

## Support Skillz Vault

If Skillz Vault is useful to you, you can [buy me a coffee via PayPal](https://www.paypal.com/paypalme/ArseniiRomanovskii).

## Quick setup with a coding agent

Paste this into a coding agent with terminal access on your Windows PC.

```text
Set up Skillz Vault on my Windows x64 PC.

1. Open the latest official release:
   https://github.com/straytags/AISKILLZVAULT/releases/latest
2. From Assets, download the EXE ending in
   _x64_portable_with_starter_skills.exe.
3. Save it in a Skillz Vault folder inside my Documents folder.
   Create the folder if needed and keep any existing Data folder.
4. Launch the downloaded EXE and tell me where you saved it.
   If a step fails, tell me which step failed and why.
```

If you don’t need the starter skill library, replace `_x64_portable_with_starter_skills.exe` with `_x64_portable.exe` in step 2.

## Get the app

| [Download with starter skills ↓](https://github.com/straytags/AISKILLZVAULT/releases/latest/download/SkillzVault_1.2.11_x64_portable_with_starter_skills.exe) | [Download app only ↓](https://github.com/straytags/AISKILLZVAULT/releases/latest/download/SkillzVault_1.2.11_x64_portable.exe) |
| :--- | :--- |
| Start with the built-in skill library. | Start with your own skills. |

Save the EXE in a folder you can write to, such as `Documents\Skillz Vault`, and double-click it. Pick your agent in the app, enable a skill, and ask the agent to use it by name.

[Release notes and files ↗](https://github.com/straytags/AISKILLZVAULT/releases/latest)

### Updating, moving the app, and WebView2

- **Update.** Close the app, replace the EXE, and keep `Data/`. That folder holds your settings, notes, favorites, and custom skills.
- **Move.** Keep the EXE and `Data/` together. To keep separate libraries, run the two editions from separate folders.
- **Missing WebView2.** Install the [Microsoft Edge WebView2 Evergreen Runtime (x64)](https://developer.microsoft.com/en-us/microsoft-edge/webview2/#download), then reopen the app.

## Screenshots

The screenshots use demo skills in the light theme. A dark theme is also available.

<p align="center">
  <a href="assets/readme/library.webp"><img src="assets/readme/library.webp" width="900" alt="Light-mode skill library with search, tags, favorites, notes, and per-skill switches"></a><br><br>
  <strong>Your whole skill library at a glance</strong><br>
  <sub>Pick an agent, see which skills are on, and keep reminders on the cards.<br>
  Here, Codex has two skills ready to use, including an accessibility review<br>
  with a note about keyboard navigation.</sub><br><br>
</p>

<p align="center">
  <a href="assets/readme/filters.webp"><img src="assets/readme/filters.webp" width="900" alt="Skill library with the tag menu open, showing Testing, Design &amp; media, and other categories"></a><br><br>
  <strong>Find a skill for the task in front of you</strong><br>
  <sub>Need a browser test or a design review? Filter by category or app,<br>
  then compare the skill descriptions to find one that fits.</sub><br><br>
</p>

<p align="center">
  <a href="assets/readme/table.webp"><img src="assets/readme/table.webp" width="900" alt="Compact table with the Favorite filter active and four starred skills visible"></a><br><br>
  <strong>Keep your go-to skills close</strong><br>
  <sub>Star the skills you reach for often and find them with the Favorite filter.<br>
  The compact table keeps your notes and on/off switches in view.</sub><br><br>
</p>

<p align="center">
  <a href="assets/readme/folders.webp"><img src="assets/readme/folders.webp" width="900" alt="Full Skillz Vault window with the Codex skill folders dialog open"></a><br><br>
  <strong>Give each agent its own skill setup</strong><br>
  <sub>Connect folders you already use, including project folders. Here, Codex<br>
  reads from two locations and saves newly enabled skills to a chosen folder.</sub><br><br>
</p>

<p align="center">
  <a href="assets/readme/editor.webp"><img src="assets/readme/editor.webp" width="900" alt="Full Skillz Vault window with a release checklist open in the editor, including a live preview and a reference file"></a><br><br>
  <strong>Turn a release checklist into a reusable skill</strong><br>
  <sub>Write or import Markdown, preview the result as you type, and attach<br>
  a reference like your release notes template. When it’s ready,<br>
  save and enable the skill for your agent in one step.</sub><br><br>
</p>

<p align="center">
  <a href="assets/readme/classification.webp"><img src="assets/readme/classification.webp" width="900" alt="Full Skillz Vault window with the Tags and apps dialog open for the Release checklist skill"></a><br><br>
  <strong>Give a skill labels you’ll remember</strong><br>
  <sub>Tag a release checklist with Testing and link it to GitHub Desktop.<br>
  The next time you need it, you can find it by either label.</sub><br><br>
</p>

<p align="center">
  <a href="assets/readme/settings.webp"><img src="assets/readme/settings.webp" width="900" alt="Full Skillz Vault window with Settings open, showing the interface language and enabled skill counts for two folders"></a><br><br>
  <strong>Set your language and check what’s enabled</strong><br>
  <sub>Choose from seven interface languages and see how many skills are enabled<br>
  in each connected folder. You can also check the app version and open<br>
  the license notices here.</sub>
</p>

## Build from source

On Windows x64, install Node.js 24 with Corepack, the Rust toolchain from `rust-toolchain.toml`, and Visual Studio Build Tools with **Desktop development with C++**.

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm portable:package
```

The builder writes an app-only EXE and SHA-256 checksums to `.TEMP/portable/`. To build both editions, download the starter-library EXE from Releases, save it in a local `portable/` folder, and pass its path to the builder. The builder copies its embedded library. Use the filename of the release you downloaded.

```powershell
corepack pnpm portable:package --library portable/SkillzVault_1.2.11_x64_portable_with_starter_skills.exe
```

`--library` also accepts a prepared ZIP containing `skills.json` and the files it declares under `<skill-id>/`.

## License

Skillz Vault is licensed under [GPL-3.0-only](LICENSE). Bundled components and skills retain their own licenses. See the [third-party notices](THIRD_PARTY_LICENSES.md).

## Project structure

```text
app/                          Next.js entry point and global styles
src/
  components/                 App screens, dialogs, and skill editor
  lib/                        Search, filters, translations, and UI logic
src-tauri/
  src/                        Windows shell, skill folders, and local storage
  tauri.conf.json             Desktop window and build settings
scripts/                      Build and package the portable editions
public/                       Logos, icons, fonts, and font licenses
assets/readme/                Screenshots used in this README
package.json                  Project version, dependencies, and build commands
pnpm-lock.yaml                Locked JavaScript dependencies
rust-toolchain.toml            Rust toolchain version
LICENSE                       GPLv3 license text
THIRD_PARTY_LICENSES.md       Third-party license overview and library sources
THIRD_PARTY_DEPENDENCIES.txt  Full dependency license texts and notices
```

Finished EXEs go in GitHub Releases. The local `portable/` folder can hold the two editions, and `delete/` can hold backups. Git ignores both folders.
