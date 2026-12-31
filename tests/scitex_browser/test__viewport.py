"""The visible size, with and without a configured viewport."""

import asyncio

from scitex_browser._viewport import viewport_size_async


class _Page:
    def __init__(self, viewport):
        self.viewport_size = viewport
        self.window = {"width": 1000, "height": 700}

    async def evaluate(self, expression, arg=None):
        return dict(self.window)


def test_configured_viewport_is_used_as_it_is():
    # Arrange
    page = _Page({"width": 800, "height": 600})
    # Act
    size = asyncio.run(viewport_size_async(page))
    # Assert
    assert size == {"width": 800, "height": 600}


def test_window_is_measured_without_a_viewport():
    # Arrange
    page = _Page(None)
    # Act
    size = asyncio.run(viewport_size_async(page))
    # Assert
    assert size == {"width": 1000, "height": 700}
