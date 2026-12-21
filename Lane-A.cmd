@echo off
setlocal
call "%~dp0Flight-Recorder.cmd" --lane-a-only
exit /b %errorlevel%
