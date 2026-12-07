@echo off
title Installazione Trade Republic Screener
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0installa.ps1"
if errorlevel 1 pause
