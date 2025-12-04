#!/bin/bash
# Script to push the UniFi MCP server to GitHub
# Run this after creating the repository on GitHub

# GitHub username - update if needed
GITHUB_USER="mjrestivo16"
REPO_NAME="mcp-unifi"

echo "Setting up GitHub remote..."
git remote add origin "https://github.com/$GITHUB_USER/$REPO_NAME.git"

echo "Pushing to GitHub..."
git branch -M main
git push -u origin main

echo "Done! Repository available at: https://github.com/$GITHUB_USER/$REPO_NAME"
