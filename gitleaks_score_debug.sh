#!/bin/bash

# Get SCAN_ID if flag '-s' is present and repo name if flag '-n' is present and rerun application if '-n' is provided
# Also with '-s' it should only accept scan_id's and '-n' should accept urls only

usage() {
    echo "Usage: $0 -s <scan_id> | -n <repo_url>"
    echo "  -s  Poll an existing scan ID (UUID format)"
    echo "  -n  Trigger a new scan for a repository URL and poll"
    exit 1
}

# Parse flags
while getopts "s:n:" opt; do
    case ${opt} in
        s ) SCAN_ID=$OPTARG ;;
        n ) REPO_URL=$OPTARG ;;
        \? ) usage ;;
    esac
done

# Validate flag presence
if [ -n "$SCAN_ID" ] && [ -n "$REPO_URL" ]; then
    echo "Error: Please provide either -s or -n, not both."
    usage
fi

if [ -z "$SCAN_ID" ] && [ -z "$REPO_URL" ]; then
    usage
fi

# Flag-specific validation and setup
if [ -n "$SCAN_ID" ]; then
    # Validate that -s only accepts scan_id's (not URLs)
    if [[ "$SCAN_ID" =~ ^http:// || "$SCAN_ID" =~ ^https:// || "$SCAN_ID" =~ ^git@ ]]; then
        echo "Error: -s flag only accepts scan IDs, not repository URLs."
        exit 1
    fi
    OUT_FILE="debug_${SCAN_ID}.md"
fi

if [ -n "$REPO_URL" ]; then
    # Validate that -n only accepts URLs
    if [[ ! "$REPO_URL" =~ ^https?:// ]] && [[ ! "$REPO_URL" =~ ^git@ ]] && [[ ! "$REPO_URL" =~ ^git:// ]]; then
        echo "Error: -n flag only accepts repository URLs."
        exit 1
    fi

    # Get repo name
    REPO_NAME=$(basename "$REPO_URL" .git)
    OUT_FILE="debug_${REPO_NAME}.md"

    echo "Triggering scan for: $REPO_URL..."
    
    # Rerun application (Trigger scan via POST API)
    RESPONSE=$(curl -s -X POST http://localhost:8080/api/scans \
        -H "Content-Type: application/json" \
        -d "{\"repoUrl\": \"$REPO_URL\"}")
        
    SCAN_ID=$(echo "$RESPONSE" | grep -o '"id":"[^"]*' | cut -d'"' -f4)

    if [ -z "$SCAN_ID" ]; then
        echo "Error: Failed to trigger new scan. API Response: $RESPONSE"
        exit 1
    fi
    
    echo "Scan successfully triggered! Scan ID: $SCAN_ID"
fi

# Loop until completion
while true; do
    # Get status
    STATUS=$(curl -s "http://localhost:8080/api/scans/$SCAN_ID" | grep -o '"status":"[^"]*' | cut -d'"' -f4)
    
    echo "Status: $STATUS"
    
    if [ "$STATUS" = "complete" ] || [ "$STATUS" = "failed" ]; then
        break
    fi
    
    sleep 5
done

# Fetch debug info
curl -s "http://localhost:8080/api/scans/$SCAN_ID/debug" > "$OUT_FILE"

echo "Debug info saved to $OUT_FILE"