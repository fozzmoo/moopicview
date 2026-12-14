import axios from 'axios';

// Cookie-only sessions: the auth cookie is httpOnly and same-origin, so the
// browser attaches it automatically. No token is stored in JS-accessible
// storage and no Authorization header is managed client-side.
const api = axios.create({
  baseURL: '/',
  withCredentials: true,
});

// On 401 (expired/invalid session), send the user to /login — except when
// already on a public auth page, where a 401 is expected (e.g. probing
// /api/auth/me while signed out on the login page itself).
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      const path = window.location.pathname;
      if (path !== '/login' && path !== '/reset-password') {
        // Clear any legacy token left by older builds, for hygiene.
        localStorage.removeItem('token');
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);

export default api;
