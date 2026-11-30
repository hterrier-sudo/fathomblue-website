/* CCB-058: forgot-password.html and reset-password.html.
   Supabase Auth REST API with plain fetch. Tokens, passwords and emails stay
   in memory: never in storage, cookies, the URL or the console. */
(() => {
  'use strict'

  const SUPABASE_URL = 'https://jndfzjbixgxytbufqsgd.supabase.co'
  // Public anon key, same as js/main.js: change both together
  const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImpuZGZ6amJpeGd4eXRidWZxc2dkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU2NDA3MzgsImV4cCI6MjA5MTIxNjczOH0.e1WKymgmWVk9XFyENZSJbRuremyVipigHzkKo1HSme0'
  const REQUEST_TIMEOUT_MS = 20000

  /* Returns { status, code, data }. Status 0 means no readable response. */
  const authRequest = async (method, path, body, accessToken) => {
    const headers = { apikey: SUPABASE_ANON_KEY }
    if (body) headers['Content-Type'] = 'application/json'
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    let status = 0
    let data = null

    try {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'omit',
        cache: 'no-store',
        signal: controller.signal
      })
      status = res.status
      try {
        data = await res.json()
      } catch {
        data = null // 204 and some server errors have no JSON body
      }
    } catch {
      status = 0
    } finally {
      clearTimeout(timer)
    }

    const code = data && typeof data.error_code === 'string' ? data.error_code : ''
    return { status, code, data }
  }

  const isOk = (res) => res.status >= 200 && res.status < 300

  const setMessage = (el, type, text) => {
    el.className = `reset__message reset__message--${type}`
    el.textContent = text
  }

  /* ---------- forgot-password.html ---------- */
  const initForgot = (form) => {
    const fields = document.getElementById('forgotFields')
    const input = document.getElementById('forgotEmail')
    const button = document.getElementById('forgotBtn')
    const message = document.getElementById('forgotMessage')
    const label = button.textContent
    const COOLDOWN_MS = 60000
    let busy = false

    const unlock = () => {
      busy = false
      button.disabled = false
      button.textContent = label
    }

    const startCooldown = () => {
      const end = Date.now() + COOLDOWN_MS
      const tick = () => {
        const left = Math.ceil((end - Date.now()) / 1000)
        if (left <= 0) {
          unlock()
          return
        }
        button.textContent = `Try again in ${left}s`
        setTimeout(tick, 1000)
      }
      tick()
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      if (busy) return

      const email = input.value.trim()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setMessage(message, 'error', 'Enter a valid email address.')
        input.focus()
        return
      }

      busy = true
      button.disabled = true
      button.textContent = 'Sending…'
      setMessage(message, 'info', '')

      const res = await authRequest('POST', 'recover', { email })

      // Only a browser that reports being offline counts as "couldn't send".
      // A gateway error has no CORS headers, so it looks the same as a dropped
      // connection, and could happen only for addresses that have an account.
      if (res.status === 0 && navigator.onLine === false) {
        setMessage(message, 'error', "We couldn't send your request. Check your internet connection and try again.")
        unlock()
        return
      }

      setMessage(message, 'success', "If there's an account for that address, we've sent a reset link. Check your spam folder too.")
      startCooldown()
    })

    fields.disabled = false
  }

  /* ---------- reset-password.html ---------- */
  const initReset = (form) => {
    const fields = document.getElementById('resetFields')
    const password = document.getElementById('newPassword')
    const confirm = document.getElementById('confirmPassword')
    const button = document.getElementById('resetBtn')
    const message = document.getElementById('resetMessage')
    const formView = document.getElementById('resetFormView')
    const invalidView = document.getElementById('resetInvalidView')
    const doneView = document.getElementById('resetDoneView')
    const signOutWarning = document.getElementById('signOutWarning')
    const label = button.textContent
    const MIN_CHARS = 10
    const MAX = 72 // Supabase counts bytes, so accented letters and emoji use more than one

    let tokenHash = ''
    let accessToken = ''
    let uncertainPassword = '' // sent, but the result is unknown
    let busy = false

    const clearSecrets = () => {
      tokenHash = ''
      accessToken = ''
      uncertainPassword = ''
      password.value = ''
      confirm.value = ''
    }

    const show = (view) => {
      for (const el of [formView, invalidView, doneView]) el.hidden = el !== view
    }

    const showInvalid = () => {
      clearSecrets()
      show(invalidView)
    }

    /* Moves the token from the address bar to memory. Never calls Supabase:
       email scanners open links and would use up the one-time token. */
    const readToken = () => {
      const token = new URLSearchParams(window.location.hash.slice(1)).get('token_hash') || ''
      history.replaceState(null, '', window.location.pathname)
      clearSecrets()
      setMessage(message, 'info', '')
      if (!/^[A-Za-z0-9_-]{16,256}$/.test(token)) {
        showInvalid()
        return
      }
      tokenHash = token
      fields.disabled = false
      show(formView)
    }

    const localError = () => {
      const length = [...password.value].length
      if (length < MIN_CHARS) return [password, 'Use at least 10 characters.']
      if (length > MAX) return [password, 'Use no more than 72 characters.']
      if (new TextEncoder().encode(password.value).length > MAX) {
        return [password, 'That password is too long. Accented letters and emoji count as more than one character.']
      }
      if (password.value !== confirm.value) return [confirm, "The two passwords don't match."]
      return null
    }

    const fail = (text) => setMessage(message, 'error', text)

    const finish = async () => {
      const res = await authRequest('POST', 'logout?scope=global', null, accessToken)
      clearSecrets()
      signOutWarning.hidden = isOk(res)
      show(doneView)
    }

    const changePassword = async () => {
      const newPassword = password.value

      // The token works once: after a successful verify, retries reuse the session
      if (!accessToken) {
        const res = await authRequest('POST', 'verify', { type: 'recovery', token_hash: tokenHash })
        if (res.status === 403 || res.code === 'otp_expired') {
          showInvalid()
          return
        }
        if (res.status === 429) {
          fail('Too many attempts. Wait a minute and try again.')
          return
        }
        if (!isOk(res) || !res.data || typeof res.data.access_token !== 'string' || !res.data.access_token) {
          fail("We couldn't check your reset link. Check your connection and try again.")
          return
        }
        accessToken = res.data.access_token
        tokenHash = ''
      }

      const res = await authRequest('PUT', 'user', { password: newPassword }, accessToken)

      // If an earlier try with this password lost its response, "same password"
      // means it is already the current one
      if (isOk(res) || (res.code === 'same_password' && newPassword === uncertainPassword)) {
        await finish()
        return
      }
      if (res.status === 0 || res.status >= 500) uncertainPassword = newPassword

      if (res.code === 'same_password') {
        fail('Choose a password that is different from your current one.')
      } else if (res.code === 'weak_password') {
        fail('That password is too easy to guess. Choose a stronger one.')
      } else if (res.status === 401 || res.status === 403) {
        showInvalid()
      } else if (res.status === 429) {
        fail('Too many attempts. Wait a minute and try again.')
      } else {
        fail("We couldn't change your password. Try again, or contact hello@fathomblueco.com.")
      }
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      if (busy) return

      const error = localError()
      if (error) {
        fail(error[1])
        error[0].focus()
        return
      }

      busy = true
      fields.disabled = true
      button.textContent = 'Changing…'
      setMessage(message, 'info', '')

      await changePassword()

      busy = false
      button.textContent = label
      fields.disabled = formView.hidden
    })

    // A second email link opened in this tab changes only the hash, without a reload
    window.addEventListener('hashchange', () => {
      if (!window.location.hash) return
      if (busy) {
        // Keep the running change; only take the token out of the address bar
        history.replaceState(null, '', window.location.pathname)
        return
      }
      readToken()
    })

    readToken()
  }

  const forgotForm = document.getElementById('forgotForm')
  const resetForm = document.getElementById('resetForm')
  if (forgotForm) initForgot(forgotForm)
  if (resetForm) initReset(resetForm)
})()
