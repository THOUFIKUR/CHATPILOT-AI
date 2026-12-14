# Releasing ChatPilot AI Builds

ChatPilot AI serves official Windows and Android builds directly from the public `chatpilot-downloads` Supabase Storage bucket at stable URLs:

- **Android APK:** `https://bxtqwqarxddrnkshwezg.supabase.co/storage/v1/object/public/chatpilot-downloads/android/chatpilot-android-latest.apk`
- **Windows Installer:** `https://bxtqwqarxddrnkshwezg.supabase.co/storage/v1/object/public/chatpilot-downloads/windows/chatpilot-windows-latest.exe`

The frontend reads these URLs from `VITE_ANDROID_DOWNLOAD_URL` and `VITE_WINDOWS_DOWNLOAD_URL` (with the above URLs as defaults in `frontend/src/components/DownloadAppModal.tsx`).

## Prerequisites

- **Windows build:** Node.js, Rust toolchain, and Tauri v2 CLI (`@tauri-apps/cli` in `frontend/devDependencies`).
- **Android build:** Android SDK, NDK, and Java/Gradle configured for `tauri android build`.
- **Upload credentials:** `SUPABASE_URL` and `SUPABASE_SECRET_KEY` from the root `.env` file. Never place `SUPABASE_SECRET_KEY` in `frontend/.env` or any `VITE_*` variable.

## 1. Bump Version (Optional)

When cutting a new version:

1. Update `"version"` in `frontend/src-tauri/tauri.conf.json`.
2. Update the footer label (`Direct Official Builds • v0.1.0`) in `frontend/src/components/DownloadAppModal.tsx`.

## 2. Build the Windows Installer

Run from `frontend/`:

```powershell
cd frontend
npx tauri build
```

`tauri.conf.json` runs `npm run build` automatically as `beforeBuildCommand`.
The NSIS `.exe` installer is generated under:

- `frontend/src-tauri/target/release/bundle/nsis/`

## 3. Build the Android APK

Run from `frontend/` after the Windows build completes (so Cargo/dist outputs do not collide):

```powershell
cd frontend
npx tauri android build --apk
```

The signed/unsigned release APK is generated under:

- `frontend/src-tauri/gen/android/app/build/outputs/apk/universal/release/`

## 4. Upload and Replace in Supabase Storage

Upload each artifact with `x-upsert: true` so the stable `-latest` URLs are updated in place without changing frontend configuration.

### PowerShell Example (using root `.env`)

```powershell
# Load SUPABASE_URL and SUPABASE_SECRET_KEY from root .env
Get-Content .env | ForEach-Object {
  if ($_ -match '^\s*([^#][^=]+)=(.*)$') {
    [Environment]::SetEnvironmentVariable($matches[1].Trim(), $matches[2].Trim(), 'Process')
  }
}

$base = "$env:SUPABASE_URL/storage/v1/object/chatpilot-downloads"
$headers = @{
  "Authorization" = "Bearer $env:SUPABASE_SECRET_KEY"
  "apikey"        = $env:SUPABASE_SECRET_KEY
  "x-upsert"      = "true"
}

# Upload Android APK
Invoke-RestMethod -Method Post `
  -Uri "$base/android/chatpilot-android-latest.apk" `
  -Headers ($headers + @{ "Content-Type" = "application/vnd.android.package-archive" }) `
  -InFile "<path-to-built-apk>"

# Upload Windows EXE installer
Invoke-RestMethod -Method Post `
  -Uri "$base/windows/chatpilot-windows-latest.exe" `
  -Headers ($headers + @{ "Content-Type" = "application/x-msdownload" }) `
  -InFile "<path-to-built-exe>"
```

## 5. Verify Public Downloads

Confirm both public URLs return HTTP `200` and non-zero `Content-Length`:

```powershell
Invoke-WebRequest -Method Head -Uri "https://bxtqwqarxddrnkshwezg.supabase.co/storage/v1/object/public/chatpilot-downloads/android/chatpilot-android-latest.apk" | Select-Object StatusCode, Headers
Invoke-WebRequest -Method Head -Uri "https://bxtqwqarxddrnkshwezg.supabase.co/storage/v1/object/public/chatpilot-downloads/windows/chatpilot-windows-latest.exe" | Select-Object StatusCode, Headers
```
