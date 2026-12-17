# Utility bill automation

Runs the water and sewer bill downloaders together.

## What to double-click

| To... | Double-click |
| --- | --- |
| See the latest water and sewer payment history | `View Payment History.bat` |
| Download this month's water and sewer bills | `Download All Utility Bills.bat` |
| Create this month's Gmail drafts (download bills first) | `Create Gmail Drafts for Utility Bills.bat` |
| See recent water usage | `Water Bill\view-water-usage.bat` |

`View Payment History.bat` checks both portals for new payments, updates the spreadsheets in
`Check_payments\`, and opens the payment history page. If a portal can't be reached, it still opens
the page with the last saved data and shows a warning.

## Run both for the current month

Double-click:

```text
Download All Utility Bills.bat
```

Or run from PowerShell:

```powershell
cd "C:\Users\Jay Chun\Documents\MEL Heritage Properties\Real Estate\Automation"
.\download-all-utility-bills.ps1
```

## Run both for a specific month

```powershell
.\download-all-utility-bills.ps1 -Month 2026-05
```

## Download all bills currently visible in both portals

```powershell
.\download-all-utility-bills.ps1 -All
```

## Show browsers while running

```powershell
.\download-all-utility-bills.ps1 -Month 2026-05 -Visible
```

## Create Gmail Drafts

Create one Gmail draft per property. Each draft includes that property's water PDF and sewer PDF.
The property list and account numbers are loaded from the latest water and sewer tracker data, so additional portal logins are included automatically.

First create `.env` from `.env.example`, then add your Gmail app password.

Install the root email dependencies once:

```powershell
npm install
```

Then run:

```powershell
node .\create-gmail-drafts.mjs --month=2026-05
```

Validate the drafts without creating or sending anything:

```powershell
node .\create-gmail-drafts.mjs --month=2026-05 --dry-run
```

Create a draft for just one property:

```powershell
node .\create-gmail-drafts.mjs --month=2026-05 --property="18208 EDINBORO AVE"
```

Or double-click:

```text
Create Gmail Drafts for Utility Bills.bat
```
