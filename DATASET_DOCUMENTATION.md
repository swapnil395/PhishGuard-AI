# PhishGuard AI dataset record (fill in before the main evaluation)

Do not assume the six-message pilot is real-world data. Preserve its exact original
file and previous report. Use this template for the separately prepared dataset.
Do not include credentials, personal data, or active links in public artifacts.

- Dataset name/version:
- Date frozen:
- Data source and citation/URL:
- License/permission and collection conditions:
- Message type(s) and language(s):
- Sampling approach and seed (if applicable):
- Original source label definitions:
- Annotation guide version:
- Annotator roles (record approved identifiers, not private information):
- Number of independent annotators:
- How disagreements were adjudicated:
- Inter-annotator agreement, if actually measured:
- Deduplication method and number removed:
- How development and held-out test material were separated:
- Number of messages in each class:
- Redaction/anonymisation procedure and whether text was sent to third-party API:
- Dataset SHA-256 (reported automatically by evaluate-research.js):
- Known limitations:

## Proposed label guide

- Safe: legitimate/benign according to available evidence.
- Suspicious: concerning or ambiguous; evidence does not support a definitive high-risk label.
- High: clear evidence of phishing or harmful social engineering based on the permitted message data.

A spam/ham dataset is not automatically a phishing dataset. Do not infer high-risk
labels merely from spam, URL presence, urgency, or model output. Keep source labels
and independent annotation decisions separately. Freeze labels before testing.
The evaluator detects normalized exact duplicates; manually check near-duplicates,
cross-split leakage, and repeated campaigns. Do not select examples after seeing
the methods' errors in the final test.

## Compatible JSON format

A JSON array of objects with unique id, message, and label. Additional metadata
such as source, sourceRecordId, messageType, annotator labels and adjudication
may be stored, but does not enter the classifier.

The original six examples were not supplied with the pasted code; no replacement
messages or fabricated provenance are included in this package.
