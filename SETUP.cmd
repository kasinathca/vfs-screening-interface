@echo off
setlocal
node "%~dp0project-deps.cjs" setup %*
exit /b %errorlevel%
