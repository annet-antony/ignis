import { useEffect, useRef, useState } from 'react'

const INTERVAL_MS = 5000

// Cross-fading hero slideshow that advances on its own every INTERVAL_MS.
// Dots and swipes jump to a slide and restart the timer from there.
export default function Slideshow({ slides, title, eyebrow, children }) {
  const [index, setIndex] = useState(0)
  const touchX = useRef(null)
  const count = slides.length

  const go = (i) => setIndex(((i % count) + count) % count)

  // Re-armed on every change, so a manual jump gets a full 5 s too.
  useEffect(() => {
    const t = setTimeout(() => setIndex((i) => (i + 1) % count), INTERVAL_MS)
    return () => clearTimeout(t)
  }, [index, count])

  return (
    <section
      className="hero"
      aria-roledescription="carousel"
      aria-label={title}
      onTouchStart={(e) => (touchX.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (touchX.current == null) return
        const dx = e.changedTouches[0].clientX - touchX.current
        if (Math.abs(dx) > 40) go(index + (dx < 0 ? 1 : -1))
        touchX.current = null
      }}
    >
      {slides.map(({ src, alt, position, tagline }, i) => (
        <div
          key={tagline}
          className={`slide ${i === index ? 'active' : ''}`}
          aria-hidden={i !== index}
          aria-roledescription="slide"
          aria-label={`${i + 1} of ${count}`}
        >
          <img src={src} alt={alt} style={{ objectPosition: position }} />
        </div>
      ))}
      <div className="hero-scrim" />
      <div className="hero-text">
        <div className="hero-content">
          {eyebrow && <p className="hero-eyebrow">{eyebrow}</p>}
          <h1 className="hero-title">{title}</h1>
          <p key={index} className="hero-tagline">{slides[index].tagline}</p>
          {children}
        </div>
      </div>
      <div className="hero-dots">
        {slides.map((s, i) => (
          <button
            key={s.tagline}
            className={i === index ? 'on' : ''}
            onClick={() => go(i)}
            aria-label={`Show slide ${i + 1}`}
            aria-current={i === index}
          />
        ))}
      </div>
    </section>
  )
}
