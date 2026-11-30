# Utility payment dashboard

Open `View Utility Payment Dashboard.bat` in the Water Bill folder to build and view the latest saved water and sewer data locally. No passwords are included in the webpage.

`Update Combined Payment Tracker.bat` refreshes the portal data and also rebuilds this local dashboard. The hosted private webpage is a published snapshot; local refreshes do not automatically publish it.

Water figures are latest bill amounts, while sewer figures are portal balances. Unknown amounts stay unknown. Payment activity is not bank reconciliation, and dashboard activity may overlap payment-history records.

Build: `node build.mjs`. Browser checks (with the preview server on port 4173): `node verify.mjs`.
