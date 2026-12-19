@echo off
setlocal
rem Double-click (or "Revive: sign and publish launcher" in VS Code's Run list) to release a launcher:
rem   1. signs you in to AWS if needed (a browser window opens); only an allowed sign-in may use the signing key,
rem   2. runs pnpm publish-launcher: it takes the build GitHub Actions staged for the newest launcher version on main,
rem      checks it, asks you to type the version, signs it with the KMS key and publishes it to every player.
rem Before running: raise "version" in apps\launcher\package.json, push to main, and wait for the "Release launcher"
rem run to finish (it stages the build). Nothing is uploaded if a check fails. The AWS profile and the
rem names of Revive's services come from %USERPROFILE%\.revive\release.env (apps\launcher\README.md "Release settings").
cd /d "%~dp0.." || exit /b 1
if not defined REVIVE_RELEASE_CONFIG set "REVIVE_RELEASE_CONFIG=%USERPROFILE%\.revive\release.env"
if not exist "%REVIVE_RELEASE_CONFIG%" (
    echo No release settings file: %REVIVE_RELEASE_CONFIG%
    pause
    exit /b 1
)
for /f "usebackq eol=# tokens=1,* delims==" %%a in ("%REVIVE_RELEASE_CONFIG%") do if not defined %%a set "%%a=%%b"
aws sts get-caller-identity >nul 2>&1
if errorlevel 1 (
    echo Signing in to AWS ...
    aws sso login
    if errorlevel 1 (
        echo AWS sign-in failed.
        pause
        exit /b 1
    )
)
call pnpm publish-launcher %*
echo.
pause
