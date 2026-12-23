# Project notes

## Keep the feature document current

Whenever a feature is added, changed, renamed or removed, in the same change:

1. Update `docs/feature.md` to describe what the application now does.
2. Run `python docs/build_feature_pdf.py` to regenerate `docs/feature.pdf`.

The document is for readers outside the development team: describe what users can do, not how it is coded, and list only features that exist.
