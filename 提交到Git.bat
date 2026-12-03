@echo off
cd /d "%~dp0"

git config user.name >nul 2>&1
if errorlevel 1 goto NOIDENT

echo ============================================
echo   Xingyue - commit to git
echo ============================================
echo.
echo [1/4] Files to be committed:
echo.
git status --short
echo.
echo     Make sure the list has NO  data\  dist*  setup*  node_modules
echo     Press any key to continue,  Ctrl+C to cancel.
pause >nul

echo.
echo [2/4] git add -A
git add -A
if errorlevel 1 goto FAILED

echo.
echo [3/4] git commit
git commit -m "feat: xingyue v1.4.0 - routes/lib refactor, SQLite storage, multi-device handoff, mobile layout, player core"
if errorlevel 1 goto FAILED

echo.
echo [4/4] rename branch to main
git branch -M main

echo.
echo ============================================
echo   DONE
git log --oneline -1
echo ============================================
echo.
echo Next steps:
echo   1) Create an EMPTY repo at https://github.com/new
echo      (do NOT tick README / gitignore / license)
echo   2) Run these two lines in this folder:
echo.
echo      git remote add origin https://github.com/USERNAME/REPO.git
echo      git push -u origin main
echo.
pause
exit /b 0

:NOIDENT
echo.
echo [!] git identity is NOT configured.
echo     Run these two commands first, then double-click this file again:
echo.
echo     git config --global user.name  "Your Name"
echo     git config --global user.email "you@example.com"
echo.
pause
exit /b 1

:FAILED
echo.
echo [!] Something failed. Read the message above.
echo.
pause
exit /b 1
