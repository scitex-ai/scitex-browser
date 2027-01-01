scitex_browser.pdf
==================

.. automodule:: scitex_browser.pdf
   :members:
   :undoc-members:
   :show-inheritance:

Save a web article as local evidence
-----------------------------------

Install the optional PyMuPDF backend separately with ``pip install 'PyMuPDF>=1.24.3'``.
Install Chromium with ``python -m playwright install chromium``.

.. code-block:: python

   from scitex_browser.pdf import save_web_evidence

   save_web_evidence(
       "https://example.org/article",
       "A sentence quoted in your work.",
       "local-evidence/article",
   )

Use a new local folder outside your publication or source repository. The
folder holds Chromium's printout in ``source.pdf``, a copy with boxes in
``marked.pdf``, and ``capture.json`` with the requested and final URLs, capture
time in UTC, and the SHA-256 of both PDFs. The JSON can accompany a local
verification record.

Copy the quote as printed. Matching uses selectable PDF text with the same
case and punctuation. Whitespace and line wraps are handled, but scanned
images and some complex layouts need manual review. If the quote is missing
or repeated, the function raises an error and leaves no evidence folder.
