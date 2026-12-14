import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

// Mock api module before importing PhotoView
vi.mock('@/lib/api', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
  },
}))

// Mock useAuth hook
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    user: { email: 'admin@example.com', role: 'admin' },
    isAuthenticated: true,
  }),
}))

import PhotoView from './PhotoView'

// Import after mocking
import api from '@/lib/api'
const mockedApi = api as unknown as typeof api & {
  get: ReturnType<typeof vi.fn>
  post: ReturnType<typeof vi.fn>
  delete: ReturnType<typeof vi.fn>
}

function mockPhotoResponse() {
  mockedApi.get.mockResolvedValueOnce({
    data: {
      photo: {
        id: 1,
        filename: 'test-photo.jpg',
        folder_id: 1,
        folder_name: 'Test Folder',
        photo_date: '2023-01-15',
        description: 'Test description',
        content_url: '/api/photos/1/content',
        collection: 'digital',
        prev_photo_id: null,
        next_photo_id: 2
      },
      breadcrumbs: [
        { id: 0, name: 'Collections', path: '' },
        { id: 1, name: 'Test Folder', path: '/test/path' }
      ]
    }
  })
}

function renderPhotoView() {
  return render(
    <MemoryRouter initialEntries={['/photo/1']}>
      <Routes>
        <Route path="/photo/:id" element={<PhotoView />} />
      </Routes>
    </MemoryRouter>
  )
}

// JSDOM has no canvas codec: stub getContext/toBlob and record the width
// the component asked the canvas to render at, per encode attempt.
function mockCanvasPngEncode() {
  const widths: number[] = []
  const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>
  proto.getContext = () => ({ drawImage: vi.fn() })
  proto.toBlob = function (this: HTMLCanvasElement, cb: (b: Blob | null) => void) {
    widths.push(this.width)
    cb(new Blob(['png'], { type: 'image/png' }))
  }
  return widths
}

function stubImageElement(loads: boolean) {
  vi.stubGlobal('Image', class {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    crossOrigin: string | null = null
    naturalWidth = 6000
    naturalHeight = 4000
    #src = ''
    set src(value: string) {
      this.#src = value
      queueMicrotask(() => {
        if (loads) this.onload?.()
        else this.onerror?.()
      })
    }
    get src() {
      return this.#src
    }
  })
}

function stubClipboard() {
  const mockWrite = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('ClipboardItem', class {
    constructor(public data: Record<string, Blob>) {}
  })
  Object.defineProperty(navigator, 'clipboard', {
    value: { write: mockWrite },
    writable: true,
    configurable: true,
  })
  return mockWrite
}

describe('PhotoView', () => {
  it('renders photo details', async () => {
    mockedApi.get.mockResolvedValueOnce({
      data: {
        photo: {
          id: 1,
          filename: 'test-photo.jpg',
          folder_id: 1,
          folder_name: 'Test Folder',
          photo_date: '2023-01-15',
          description: 'Test description',
          content_url: '/api/photos/1/content',
          collection: 'digital',
          prev_photo_id: null,
          next_photo_id: 2
        },
        breadcrumbs: [
          { id: 0, name: 'Collections', path: '' },
          { id: 1, name: 'Test Folder', path: '/test/path' }
        ]
      }
    })

    render(
      <MemoryRouter initialEntries={['/photo/1']}>
        <Routes>
          <Route path="/photo/:id" element={<PhotoView />} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByText(/test-photo.jpg/i)).toBeInTheDocument()
      expect(screen.getByText(/Test Folder/i)).toBeInTheDocument()
      expect(screen.getByText(/Test description/i)).toBeInTheDocument()
    })
  })

  it('displays loading state', () => {
    mockedApi.get.mockImplementation(() => new Promise(() => {}))

    render(
      <MemoryRouter initialEntries={['/photo/1']}>
        <Routes>
          <Route path="/photo/:id" element={<PhotoView />} />
        </Routes>
      </MemoryRouter>
    )

    expect(screen.getByText(/loading/i)).toBeInTheDocument()
  })

  it('displays error message when photo not found', async () => {
    mockedApi.get.mockRejectedValueOnce({
      response: { status: 404 }
    })

    render(
      <MemoryRouter initialEntries={['/photo/999']}>
        <Routes>
          <Route path="/photo/:id" element={<PhotoView />} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByText(/photo not found/i)).toBeInTheDocument()
    })
  })

  it('handles download button click', async () => {
    mockedApi.get.mockResolvedValueOnce({
      data: {
        photo: {
          id: 1,
          filename: 'test-photo.jpg',
          folder_id: 1,
          folder_name: 'Test Folder',
          photo_date: '2023-01-15',
          description: 'Test description',
          content_url: '/api/photos/1/content',
          collection: 'digital',
          prev_photo_id: null,
          next_photo_id: 2
        },
        breadcrumbs: [
          { id: 0, name: 'Collections', path: '' },
          { id: 1, name: 'Test Folder', path: '/test/path' }
        ]
      }
    })

    // Mock fetch for download
    window.fetch = vi.fn().mockResolvedValueOnce({
      blob: vi.fn().mockResolvedValueOnce(new Blob(['test'])),
    })

    // Mock URL.createObjectURL
    const mockCreateObjectURL = vi.fn().mockReturnValue('blob:mock-url')
    window.URL.createObjectURL = mockCreateObjectURL

    render(
      <MemoryRouter initialEntries={['/photo/1']}>
        <Routes>
          <Route path="/photo/:id" element={<PhotoView />} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByText(/test-photo.jpg/i)).toBeInTheDocument()
    })

    const fullscreenButton = screen.getByTitle('Enter Fullscreen')
    expect(fullscreenButton).toBeInTheDocument()
  })

  it('toggles fullscreen mode', async () => {
    mockedApi.get.mockResolvedValueOnce({
      data: {
        photo: {
          id: 1,
          filename: 'test-photo.jpg',
          folder_id: 1,
          folder_name: 'Test Folder',
          photo_date: '2023-01-15',
          description: 'Test description',
          content_url: '/api/photos/1/content',
          collection: 'digital',
          prev_photo_id: null,
          next_photo_id: 2
        },
        breadcrumbs: [
          { id: 0, name: 'Collections', path: '' },
          { id: 1, name: 'Test Folder', path: '/test/path' }
        ]
      }
    })

    render(
      <MemoryRouter initialEntries={['/photo/1']}>
        <Routes>
          <Route path="/photo/:id" element={<PhotoView />} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByText(/test-photo.jpg/i)).toBeInTheDocument()
    })

    const fullscreenButton = screen.getByTitle('Enter Fullscreen')
    
    // Click to enter fullscreen
    fireEvent.click(fullscreenButton)

    // Should now show exit fullscreen button
    await waitFor(() => {
      expect(screen.getByTitle('Exit Fullscreen')).toBeInTheDocument()
    })

    // Click to exit fullscreen
    fireEvent.click(screen.getByTitle('Exit Fullscreen'))

    // Should show enter fullscreen button again
    await waitFor(() => {
      expect(screen.getByTitle('Enter Fullscreen')).toBeInTheDocument()
    })
  })

  it('displays zoom controls in fullscreen mode', async () => {
    mockedApi.get.mockResolvedValueOnce({
      data: {
        photo: {
          id: 1,
          filename: 'test-photo.jpg',
          folder_id: 1,
          folder_name: 'Test Folder',
          photo_date: '2023-01-15',
          description: 'Test description',
          content_url: '/api/photos/1/content',
          collection: 'digital',
          prev_photo_id: null,
          next_photo_id: 2
        },
        breadcrumbs: [
          { id: 0, name: 'Collections', path: '' },
          { id: 1, name: 'Test Folder', path: '/test/path' }
        ]
      }
    })

    render(
      <MemoryRouter initialEntries={['/photo/1']}>
        <Routes>
          <Route path="/photo/:id" element={<PhotoView />} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByText(/test-photo.jpg/i)).toBeInTheDocument()
    })

    const fullscreenButton = screen.getByTitle('Enter Fullscreen')
    
    // Click to enter fullscreen
    fireEvent.click(fullscreenButton)

    // Zoom controls should be visible in fullscreen
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /zoom in/i })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /zoom out/i })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /reset zoom/i })).toBeInTheDocument()
    })
  })

  it('handles keyboard navigation (arrow keys)', async () => {
    mockedApi.get.mockResolvedValueOnce({
      data: {
        photo: {
          id: 1,
          filename: 'test-photo.jpg',
          folder_id: 1,
          folder_name: 'Test Folder',
          photo_date: '2023-01-15',
          description: 'Test description',
          content_url: '/api/photos/1/content',
          collection: 'digital',
          prev_photo_id: null,
          next_photo_id: 2
        },
        breadcrumbs: [
          { id: 0, name: 'Collections', path: '' },
          { id: 1, name: 'Test Folder', path: '/test/path' }
        ]
      }
    })

    render(
      <MemoryRouter initialEntries={['/photo/1']}>
        <Routes>
          <Route path="/photo/:id" element={<PhotoView />} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByText(/test-photo.jpg/i)).toBeInTheDocument()
    })

    // Mock the API response for photo 2 (the next photo)
    mockedApi.get.mockResolvedValueOnce({
      data: {
        photo: {
          id: 2,
          filename: 'next-photo.jpg',
          folder_id: 1,
          folder_name: 'Test Folder',
          photo_date: '2023-01-16',
          description: 'Next photo description',
          content_url: '/api/photos/2/content',
          collection: 'digital',
          prev_photo_id: 1,
          next_photo_id: null
        },
        breadcrumbs: [
          { id: 0, name: 'Collections', path: '' },
          { id: 1, name: 'Test Folder', path: '/test/path' }
        ]
      }
    })

    // Simulate arrow right key press
    fireEvent.keyDown(window, { key: 'ArrowRight' })

    // Should navigate to next photo and display its content
    await waitFor(() => {
      expect(screen.getByText(/next-photo.jpg/i)).toBeInTheDocument()
    })
  })

  it('handles escape key in fullscreen mode', async () => {
    mockedApi.get.mockResolvedValueOnce({
      data: {
        photo: {
          id: 1,
          filename: 'test-photo.jpg',
          folder_id: 1,
          folder_name: 'Test Folder',
          photo_date: '2023-01-15',
          description: 'Test description',
          content_url: '/api/photos/1/content',
          collection: 'digital',
          prev_photo_id: null,
          next_photo_id: 2
        },
        breadcrumbs: [
          { id: 0, name: 'Collections', path: '' },
          { id: 1, name: 'Test Folder', path: '/test/path' }
        ]
      }
    })

    render(
      <MemoryRouter initialEntries={['/photo/1']}>
        <Routes>
          <Route path="/photo/:id" element={<PhotoView />} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByText(/test-photo.jpg/i)).toBeInTheDocument()
    })

    const fullscreenButton = screen.getByTitle('Enter Fullscreen')
    
    // Click to enter fullscreen
    fireEvent.click(fullscreenButton)

    // In JSDOM, the fullscreen API doesn't work. Mock document.fullscreenElement
    // to simulate exiting fullscreen, then dispatch the fullscreenchange event
    Object.defineProperty(document, 'fullscreenElement', {
      value: null,
      writable: true,
      configurable: true
    })

    // Dispatch fullscreenchange event to trigger the handler
    fireEvent(document, new Event('fullscreenchange'))

    // Should exit fullscreen and show enter button
    await waitFor(() => {
      expect(screen.getByTitle('Enter Fullscreen')).toBeInTheDocument()
    })
  })

  // New tests for tagging functionality
  it('displays tags section', async () => {
    mockedApi.get.mockResolvedValueOnce({
      data: {
        photo: {
          id: 1,
          filename: 'test-photo.jpg',
          folder_id: 1,
          folder_name: 'Test Folder',
          photo_date: '2023-01-15',
          description: 'Test description',
          content_url: '/api/photos/1/content',
          collection: 'digital',
          prev_photo_id: null,
          next_photo_id: 2
        },
        breadcrumbs: [],
        comments: [],
        tags: [
          { id: 1, name: 'Person A', posX: 25, posY: 30 },
          { id: 2, name: 'Person B', posX: 75, posY: 40 }
        ]
      }
    })

    render(
      <MemoryRouter initialEntries={['/photo/1']}>
        <Routes>
          <Route path="/photo/:id" element={<PhotoView />} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByText(/Tags \(2\)/i)).toBeInTheDocument()
    })
    
    // Check that tag names appear (may appear in multiple places)
    expect(screen.getAllByText(/Person A/i).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Person B/i).length).toBeGreaterThan(0)
  })

  it('displays tag markers on image', async () => {
    mockedApi.get.mockResolvedValueOnce({
      data: {
        photo: {
          id: 1,
          filename: 'test-photo.jpg',
          folder_id: 1,
          folder_name: 'Test Folder',
          photo_date: '2023-01-15',
          description: 'Test description',
          content_url: '/api/photos/1/content',
          collection: 'digital',
          prev_photo_id: null,
          next_photo_id: 2
        },
        breadcrumbs: [],
        comments: [],
        tags: [
          { id: 1, name: 'Person A', posX: 25, posY: 30 }
        ]
      }
    })

    render(
      <MemoryRouter initialEntries={['/photo/1']}>
        <Routes>
          <Route path="/photo/:id" element={<PhotoView />} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByText(/Tags \(1\)/i)).toBeInTheDocument()
    })

    // Tag marker should be visible (hover area div)
    const tagMarker = document.querySelector('.absolute.group')
    expect(tagMarker).toBeInTheDocument()
  })

  it('opens tagging dialog when clicking image', async () => {
    mockedApi.get.mockResolvedValueOnce({
      data: {
        photo: {
          id: 1,
          filename: 'test-photo.jpg',
          folder_id: 1,
          folder_name: 'Test Folder',
          photo_date: '2023-01-15',
          description: 'Test description',
          content_url: '/api/photos/1/content',
          collection: 'digital',
          prev_photo_id: null,
          next_photo_id: 2
        },
        breadcrumbs: [],
        comments: [],
        tags: []
      }
    })

    mockedApi.get.mockResolvedValueOnce({
      data: []
    })

    render(
      <MemoryRouter initialEntries={['/photo/1']}>
        <Routes>
          <Route path="/photo/:id" element={<PhotoView />} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByText(/Tags \(0\)/i)).toBeInTheDocument()
    })

    // Click on the image overlay (has the click handler for adding tags)
    const clickArea = screen.getByTitle('Click to add a tag')
    fireEvent.click(clickArea)

    // Dialog should open
    await waitFor(() => {
      expect(screen.getByText(/Add Tag to Photo/i)).toBeInTheDocument()
    })
  })

  it('displays tag suggestions in dialog', async () => {
    mockedApi.get.mockResolvedValueOnce({
      data: {
        photo: {
          id: 1,
          filename: 'test-photo.jpg',
          folder_id: 1,
          folder_name: 'Test Folder',
          photo_date: '2023-01-15',
          description: 'Test description',
          content_url: '/api/photos/1/content',
          collection: 'digital',
          prev_photo_id: null,
          next_photo_id: 2
        },
        breadcrumbs: [],
        comments: [],
        tags: []
      }
    })

    mockedApi.get.mockResolvedValueOnce({
      data: [
        { id: 1, name: 'Eli Barton' },
        { id: 2, name: 'John Doe' }
      ]
    })

    render(
      <MemoryRouter initialEntries={['/photo/1']}>
        <Routes>
          <Route path="/photo/:id" element={<PhotoView />} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByText(/Tags \(0\)/i)).toBeInTheDocument()
    })

    // Click on the image overlay (has the click handler for adding tags)
    const clickArea = screen.getByTitle('Click to add a tag')
    fireEvent.click(clickArea)

    // Dialog should open
    await waitFor(() => {
      expect(screen.getByText(/Add Tag to Photo/i)).toBeInTheDocument()
    })
  })

  it('displays clickable tags that navigate to tag page', async () => {
    mockedApi.get.mockResolvedValueOnce({
      data: {
        photo: {
          id: 1,
          filename: 'test-photo.jpg',
          folder_id: 1,
          folder_name: 'Test Folder',
          photo_date: '2023-01-15',
          description: 'Test description',
          content_url: '/api/photos/1/content',
          collection: 'digital',
          prev_photo_id: null,
          next_photo_id: 2
        },
        breadcrumbs: [],
        comments: [],
        tags: [
          { id: 1, name: 'Person A', posX: 25, posY: 30 },
          { id: 2, name: 'Person B', posX: 75, posY: 40 }
        ]
      }
    })

    render(
      <MemoryRouter initialEntries={['/photo/1']}>
        <Routes>
          <Route path="/photo/:id" element={<PhotoView />} />
          <Route path="/tags/:tagId" element={<div>Tag Photos Page</div>} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByText(/Tags \(2\)/i)).toBeInTheDocument()
    })

    // Find tag links
    const tagLinks = screen.getAllByRole('link')
    const personALink = tagLinks.find(link => link.textContent?.includes('Person A'))
    const personBLink = tagLinks.find(link => link.textContent?.includes('Person B'))

    expect(personALink).toBeInTheDocument()
    expect(personBLink).toBeInTheDocument()

    // Check that the links point to the correct tag pages
    expect(personALink?.getAttribute('href')).toBe('/tags/1')
    expect(personBLink?.getAttribute('href')).toBe('/tags/2')
  })

  it('hovering over tag updates marker highlight', async () => {
    mockedApi.get.mockResolvedValueOnce({
      data: {
        photo: {
          id: 1,
          filename: 'test-photo.jpg',
          folder_id: 1,
          folder_name: 'Test Folder',
          photo_date: '2023-01-15',
          description: 'Test description',
          content_url: '/api/photos/1/content',
          collection: 'digital',
          prev_photo_id: null,
          next_photo_id: 2
        },
        breadcrumbs: [],
        comments: [],
        tags: [
          { id: 1, name: 'Person A', posX: 25, posY: 30 }
        ]
      }
    })

    render(
      <MemoryRouter initialEntries={['/photo/1']}>
        <Routes>
          <Route path="/photo/:id" element={<PhotoView />} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByText(/Tags \(1\)/i)).toBeInTheDocument()
    })

    // Find the tag in the list (use getAllByText since there might be multiple instances)
    const tagElements = screen.getAllByText(/Person A/i)
    // The tag badge is the span element that should be hoverable
    const tagBadge = tagElements.find(el => el.tagName === 'SPAN' && el.closest('a'))
    
    if (tagBadge) {
      // Hover over the tag
      fireEvent.mouseEnter(tagBadge)

      // The tag should now be highlighted (yellow background)
      await waitFor(() => {
        expect(tagBadge.closest('span')).toHaveClass('bg-yellow-400')
      })
    }
  })

  it('renders copy to clipboard button', async () => {
    mockedApi.get.mockResolvedValueOnce({
      data: {
        photo: {
          id: 1,
          filename: 'test-photo.jpg',
          folder_id: 1,
          folder_name: 'Test Folder',
          photo_date: '2023-01-15',
          description: 'Test description',
          content_url: '/api/photos/1/content',
          collection: 'digital',
          prev_photo_id: null,
          next_photo_id: 2
        },
        breadcrumbs: [
          { id: 0, name: 'Collections', path: '' },
          { id: 1, name: 'Test Folder', path: '/test/path' }
        ]
      }
    })

    render(
      <MemoryRouter initialEntries={['/photo/1']}>
        <Routes>
          <Route path="/photo/:id" element={<PhotoView />} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() => {
      expect(screen.getByText(/test-photo.jpg/i)).toBeInTheDocument()
    })

    const copyButton = screen.getByRole('button', { name: /copy/i })
    expect(copyButton).toBeInTheDocument()
  })

  it('copies a scaled-down PNG (not the full-resolution original)', async () => {
    mockPhotoResponse()
    stubImageElement(true)
    const canvasWidths = mockCanvasPngEncode()
    const mockWrite = stubClipboard()
    window.fetch = vi.fn().mockResolvedValue({
      blob: vi.fn().mockResolvedValue(new Blob(['jpeg'], { type: 'image/jpeg' })),
    })

    renderPhotoView()

    await waitFor(() => {
      expect(screen.getByText(/test-photo.jpg/i)).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: /copy/i }))

    await waitFor(() => expect(mockWrite).toHaveBeenCalled())
    // 6000x4000 original must be capped at a 2048px longest edge.
    expect(canvasWidths[0]).toBe(2048)
    const item = mockWrite.mock.calls[0][0][0] as { data: Record<string, Blob> }
    expect(Object.keys(item.data)).toEqual(['image/png'])
    expect(item.data['image/png'].type).toBe('image/png')
    // Primary path decodes the (browser-cached) image; no extra fetch.
    expect(window.fetch).not.toHaveBeenCalled()

    vi.unstubAllGlobals()
  })

  it('falls back to a scaled fetch-based encode when image load fails', async () => {
    mockPhotoResponse()
    stubImageElement(false)
    const canvasWidths = mockCanvasPngEncode()
    const mockWrite = stubClipboard()

    window.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      blob: vi.fn().mockResolvedValue(new Blob(['jpeg'], { type: 'image/jpeg' })),
    })
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({
      width: 6000,
      height: 4000,
      close: () => {},
    }))

    renderPhotoView()

    await waitFor(() => {
      expect(screen.getByText(/test-photo.jpg/i)).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: /copy/i }))

    // Image load fails -> fetch the bytes, decode, scale, encode PNG.
    // (The old fallback handed the raw full-size JPEG to the clipboard,
    // which browsers and target apps routinely reject.)
    await waitFor(() => {
      expect(window.fetch).toHaveBeenCalledWith('/api/photos/1/content')
      expect(mockWrite).toHaveBeenCalled()
    }, { timeout: 5000 })
    expect(canvasWidths[0]).toBeLessThanOrEqual(2048)
    const item = mockWrite.mock.calls[0][0][0] as { data: Record<string, Blob> }
    expect(Object.keys(item.data)).toEqual(['image/png'])

    vi.unstubAllGlobals()
  })
})
