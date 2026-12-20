import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { BRAND_NAME, CONTACT_EMAIL } from "../brand";
import { ArrowRight, Menu, X } from "lucide-react";
import "./experience.css";
export function ExperienceHeader() {
  const [open, setOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        // Return focus to the menu button: closing hides the nav, so
        // without this a keyboard user's focus drops to <body> and the
        // next Tab restarts from the skip link.
        menuButton.current?.focus();
      }
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);
  return (
    <header className="experience-header">
      <a className="experience-skip" href="#main-content">
        Skip to content
      </a>
      <div className="experience-header-inner">
        <Link href="/" className="experience-brand" aria-label={`${BRAND_NAME} home`}>
          <img className="experience-brand-logo" src="/brand/nirmaq-logo-navy.png" alt="NIRMAQ logo" width={720} height={485} decoding="async" />
        </Link>
        <button
          ref={menuButton}
          className="experience-menu"
          aria-expanded={open}
          aria-controls="experience-navigation"
          aria-label={open ? "Close navigation" : "Open navigation"}
          onClick={() => setOpen(!open)}
        >
          {open ? <X /> : <Menu />}
        </button>
        <nav
          id="experience-navigation"
          className={open ? "is-open" : ""}
          aria-label="Main navigation"
          onClick={() => setOpen(false)}
        >
          <a href="/#how-it-works">How it works</a>
          <Link href="/feasibility-check">Feasibility</Link>
          <Link href="/ecosystem">Ecosystem</Link>
          <Link href="/knowledge-centre">Knowledge centre</Link>
          <Link href="/contact">Contact</Link>
          <Link href="/platform/live?mode=login">Log in</Link>
          <Link className="experience-button" href="/get-started">
            Get Started <ArrowRight size={16} />
          </Link>
        </nav>
      </div>
    </header>
  );
}
export function ExperienceFooter() {
  return (
    <footer className="experience-footer">
      <div className="experience-footer-columns">
        <div>
          <h2 className="experience-footer-heading">NIRMAQ</h2>
          <p>
            Mumbai&apos;s redevelopment, reimagined. One connected platform
            for housing societies, developers, PMCs and professionals.
          </p>
        </div>
        <nav aria-label="Explore">
          <h2 className="experience-footer-heading">Explore</h2>
          <Link href="/">Home</Link>
          <Link href="/feasibility-check">Feasibility</Link>
          <Link href="/ecosystem">Ecosystem</Link>
          <Link href="/professionals/architects">Architects</Link>
          <Link href="/professionals/others">Other professionals</Link>
          <Link href="/knowledge-centre">Knowledge centre</Link>
          <Link href="/contact">Contact</Link>
        </nav>
        <nav aria-label="Knowledge">
          <h2 className="experience-footer-heading">Knowledge</h2>
          <Link href="/knowledge-centre/dcpr-2034">DCPR 2034 guide</Link>
          <Link href="/regulations">Regulations</Link>
          <Link href="/knowledge-centre/faqs">FAQs</Link>
          <Link href="/societies/documents">Documents checklist</Link>
          <Link href="/privacy/request">Privacy requests</Link>
          <Link href="/knowledge-centre">
            Full knowledge centre on nirmaq.in
          </Link>
        </nav>
        <div>
          <h2 className="experience-footer-heading">Contact</h2>
          <p>
            <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
          </p>
          <p>Mumbai, Maharashtra</p>
          {/* Phone line: add a <p><a href="tel:…">…</a></p> here once the
              owner supplies a number. */}
          <p>We reply within 1 working day.</p>
          <Link href="/privacy/request">Privacy request</Link>
        </div>
      </div>
      <div className="experience-footer-legal">
        <p>
          General information to help societies understand the redevelopment
          framework — not legal advice. Feasibility indications on this site
          are a first look only; the detailed study is done by the NIRMAQ
          team. Directory profiles are public profiles compiled from
          official public sources and are not NIRMAQ-verified.
        </p>
        <p>© {new Date().getFullYear()} NIRMAQ · Mumbai</p>
      </div>
    </footer>
  );
}
