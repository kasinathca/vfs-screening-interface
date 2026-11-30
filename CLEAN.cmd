@echo off
setlocal
node "%~dp0project-deps.cjs" clean %*
exit /b %errorlevel%
