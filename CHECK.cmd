@echo off
setlocal
node "%~dp0project-deps.cjs" check %*
exit /b %errorlevel%
