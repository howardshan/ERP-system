@echo off
rem Started at Windows logon by the "ERP LLM Gateway" scheduled task.
cd /d "%~dp0..\.."
"C:\Program Files\nodejs\node.exe" scripts\llm-gateway\server.mjs >> scripts\llm-gateway\gateway.log 2>&1
