@echo off
setlocal
call "%~dp0SETUP.cmd" || exit /b 1
pushd "%~dp0." || exit /b 1
call npm.cmd run start
set "RC=%errorlevel%"
popd
exit /b %RC%
