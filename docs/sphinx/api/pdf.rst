scitex_browser.pdf
==================

.. automodule:: scitex_browser.pdf
   :members:
   :undoc-members:
   :show-inheritance:

Save a web article as local evidence
------------------------------------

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
``marked.pdf``, and a boxed PNG preview of each page carrying the quote.
The preview shows the address and capture time. ``capture.json`` records the
requested and final URLs, capture time in UTC, quotation, page numbers, box
coordinates in PDF points, and SHA-256 of the PDF and PNG files. The JSON can
accompany a local verification record.

The capture can reach HTTP and HTTPS addresses on your local network. Run it
only with trusted addresses. Both URLs in ``capture.json`` keep the query string
(the part after ``?``), which can contain an access key. The PNG preview also
shows the final URL. Keep these files local when a URL includes a secret.

Copy the quote as printed. Matching uses selectable PDF text with the same
case and punctuation. Copying a Japanese quote across adjacent lines is
supported. Matching stops at page breaks and gaps between text regions.
Scans and complex layouts need manual review. If the quote is missing or
repeated, the function raises an error and leaves no evidence folder.

To mark a PNG captured by the Bridge, use ``mark_screenshot`` with pixel
coordinates from that PNG. It draws the same boxes on a separate file.
PNG coordinates depend on the capture size and zoom. PDF coordinates come
from the printed text layer.

Trace a capture with Clew
-------------------------

If you use Clew, record both files in the same run that saves the page.
SciTeX Browser checks the original PDF against the SHA-256 in the manifest
before registering either file with that run.

.. code-block:: python

   import scitex_clew as clew
   from scitex_browser.pdf import save_web_evidence, track_web_evidence

   with clew.session(script_path=__file__) as run:
       capture = save_web_evidence(
           "https://example.org/article",
           "A sentence quoted in your work.",
           "local-evidence/article",
       )
       track_web_evidence(capture, run)

   chain = clew.chain(str(capture / "capture.json"))

Clew uses its configured provenance store. The capture's UTC time and final
address remain in the capture manifest. Keep it beside the original PDF so
that the record can be verified later.

Compare two captures
--------------------

Pass the older bundle first and the newer bundle second. Both need the same
final URL. The comparison verifies the original PDFs against their recorded
hashes and compares their selectable text using the optional PyMuPDF backend.

.. code-block:: python

   from scitex_browser.pdf import compare_web_evidence

   compare_web_evidence(
       "local-evidence/older",
       "local-evidence/newer",
       "local-evidence/comparison",
   )

Open comparison.html to read removed and added lines side by side. Use
comparison.json for the same changes, final URL, UTC capture times, and PDF
SHA-256 values. Line wrapping can affect the result. Images, layout, and
scanned text without a text layer are outside the comparison.
