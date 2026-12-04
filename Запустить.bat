@echo off
setlocal
set "APP=%~dp0index.html"
for %%B in (msedge.exe chrome.exe) do (
  where %%B >nul 2>nul && start "" %%B --app="file:///%APP:\=/%" && exit /b 0
)
start "" "%APP%"
