# Detection reference

BlackSignal scans indexed paste content for sensitive technical and personal data using regex patterns, keyword search terms and validation rules.

## Terminology

- A **detection** or **finding** is one match produced by the scanner.
- A **detection type** or **secret type** is the category, such as `aws_key`, `personal_email` or `private_key`.
- An **indicator** is the exact detected value, such as one AWS key or one email address.

See the [glossary](../glossary.md) for related terms.

## Technical detections

- `email:password`
- `credential_assignment`
- `private_key`
- `aws_key`
- `github_token`
- `github_pat`
- `stripe_key`
- `google_api_key`
- `jwt_token`
- `slack_token`
- `discord_token`
- `connection_string`
- `onion_address`
- `auth_header`
- `credit_card`
- `sql_user_insert`
- `mysql_connect`
- `wp_config`
- `client_secret`

Additional custom search terms can be added to `backend/searchterms.txt`. Initiate reindex after changing the file.

## Personal detections

- `personal_email`
- `ssn` (US Social Security Numbers)
- `passport` (passport numbers)
- `btc_address` (Bitcoin wallet addresses)
- `eth_address` (Ethereum wallet addresses)
- `name_dob` (name and date of birth on the same line)

## Validation and false positives

Detection includes conservative checks wherever possible:

- credit-card numbers use Luhn and issuer checks
- some identifiers require a plausible format
- common documentation and placeholder values are avoided where patterns allow

No detector is perfect. Use triage to mark wrong matches as **False positive** and to escalate real data that needs follow-up.

## Scan limits

- Detection scans the first 200 KB of each file by default.
- Comprehensive reindex scans without this limit.
- Files under 32 bytes are skipped.
- The indexer reads at most 512 KB from a file.
- FTS stores at most 50,000 characters per paste.

## Where results appear

Detected categories are available as filters, paste badges, finding details and dashboard distributions. Identical content is grouped so one decision can apply to every copy.
