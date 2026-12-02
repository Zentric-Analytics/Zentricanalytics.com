# Audit PDF reproduction

These scripts generate document artifacts only. Run from the parent workspace containing Zentricanalytics.com, using the bundled Python with ReportLab, pypdf and Pillow. Windows Calibri fonts and the recorded Poppler path are required; adjust artifact paths on another machine. Input JSON is the authoritative frozen audit snapshot. These tools do not connect to live infrastructure or execute application tests.

render-audit.py writes output/pdf and copies the PDF/records ZIP/answer template to Downloads. visual-qa.py renders temporary PNGs under tmp/pdfs. A human must inspect rendered pages before marking visual QA complete. Runtime and source baseline hashes remain distinct from the later documentation commit.
