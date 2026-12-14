@echo off
title Code Mentor Bot
if not exist .env copy .env.example .env
if not exist node_modules (
  echo Installing dependencies...
  npm install
)
npm start
pause
