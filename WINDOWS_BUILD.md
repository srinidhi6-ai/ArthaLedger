# Building ArthaLedger as a Windows `.exe`

This project is pre-configured to package **ArthaLedger** as a standalone Windows desktop app (both an installer and a portable `.exe`).

Because this cloud sandbox runs on Linux, the `.exe` binary must be generated either on a Windows PC or via GitHub Actions.

## Option 1: One-Click Build on Windows
1. Download or clone this project folder onto your Windows PC.
2. Make sure [Node.js LTS](https://nodejs.org/) is installed.
3. Double-click **`build-windows.bat`**.
4. When finished, your executables will be inside the **`release\`** folder:
   - `ArthaLedger-Setup-0.0.0-x64.exe` (installer)
   - `ArthaLedger-Portable-0.0.0-x64.exe` (portable, no install needed)

## Option 2: Build in the Cloud with GitHub Actions (no local Node.js needed)
1. Push this project to a GitHub repository.
2. Open the **Actions** tab, select **Build Windows Executable**, and click **Run workflow**.
3. Download **`ArthaLedger-Windows-Exe`** from the completed run artifacts.

## Optional: AI Features (`.env`)
- To enable AI advisor/statement-parsing endpoints locally inside the `.exe`, create a `.env` file next to the `.exe` (or in `%APPDATA%\ArthaLedger\.env`) containing:
  ```env
  GEMINI_API_KEY=your_key_here
  ```
- Live Indian stock/NPS/SGB quotes and dividend/news updates work directly without any key.

## Optional: Hosted Cloud Mode (Zero Local API Key Needed)
If you publish the web app and want the `.exe` to open the live cloud deployment directly, create `electron/config.json` before building:
```json
{
  "remoteUrl": "https://your-published-app-url"
}
```
