import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { AuthProvider, useAuth } from './useAuth'

vi.mock('@/lib/api', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
  },
}))

import api from '@/lib/api'
const mockedApi = api as unknown as {
  get: ReturnType<typeof vi.fn>
  post: ReturnType<typeof vi.fn>
}

function Probe() {
  const { isAuthenticated, user, login, logout } = useAuth()
  return (
    <div>
      <span>{isAuthenticated ? `authed:${user?.email}` : 'anon'}</span>
      <button onClick={() => void login('test@example.com', 'password1234')}>do-login</button>
      <button onClick={() => void logout()}>do-logout</button>
    </div>
  )
}

describe('useAuth (cookie sessions)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })

  it('probes /api/auth/me on mount instead of reading a stored token', async () => {
    mockedApi.get.mockResolvedValueOnce({ data: { email: 'test@example.com', role: 'user' } })
    render(<AuthProvider><Probe /></AuthProvider>)
    await waitFor(() => expect(screen.getByText('authed:test@example.com')).toBeInTheDocument())
    expect(mockedApi.get).toHaveBeenCalledWith('/api/auth/me')
    expect(localStorage.getItem('token')).toBeFalsy()
  })

  it('is anonymous when /api/auth/me rejects', async () => {
    mockedApi.get.mockRejectedValueOnce(new Error('401'))
    render(<AuthProvider><Probe /></AuthProvider>)
    await waitFor(() => expect(screen.getByText('anon')).toBeInTheDocument())
  })

  it('login posts credentials then loads the user via /me, storing nothing', async () => {
    mockedApi.get.mockRejectedValueOnce(new Error('401'))
    mockedApi.post.mockResolvedValueOnce({ data: { status: 'logged in' } })
    mockedApi.get.mockResolvedValueOnce({ data: { email: 'test@example.com', role: 'admin' } })
    render(<AuthProvider><Probe /></AuthProvider>)
    await waitFor(() => expect(screen.getByText('anon')).toBeInTheDocument())

    fireEvent.click(screen.getByText('do-login'))
    await waitFor(() => expect(screen.getByText('authed:test@example.com')).toBeInTheDocument())
    expect(mockedApi.post).toHaveBeenCalledWith('/api/auth/login', {
      email: 'test@example.com',
      password: 'password1234',
    })
    expect(localStorage.getItem('token')).toBeFalsy()
  })

  it('logout posts to the server and clears state', async () => {
    mockedApi.get.mockResolvedValueOnce({ data: { email: 'test@example.com', role: 'user' } })
    mockedApi.post.mockResolvedValueOnce({ data: { status: 'logged out' } })
    render(<AuthProvider><Probe /></AuthProvider>)
    await waitFor(() => expect(screen.getByText('authed:test@example.com')).toBeInTheDocument())

    fireEvent.click(screen.getByText('do-logout'))
    await waitFor(() => expect(screen.getByText('anon')).toBeInTheDocument())
    expect(mockedApi.post).toHaveBeenCalledWith('/api/auth/logout')
  })
})
