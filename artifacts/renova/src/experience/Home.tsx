import { useEffect, useState } from "react";
import { Link } from "wouter";
import {
  ArrowRight,
  Building2,
  BriefcaseBusiness,
  ClipboardCheck,
  Compass,
  ShieldCheck,
  UsersRound,
  Layers3,
  X,
} from "lucide-react";
import { ExperienceHeader, ExperienceFooter } from "./Header";
import { ContactForm } from "./ContactForm";
import { BRAND_NAME } from "../brand";

/**
 * Intro video shown by the hero's "Discover How It Works" control.
 * The current file is the placeholder source; when the owner's updated
 * NIRMAQ video arrives, swapping it in is a one-line change here. The
 * file itself is referenced only — never modified (repo protection).
 */
const INTRO_VIDEO_SRC = "/renova-intro.mp4";

const steps = [
  {
    title: "Choose Your Role",
    text: "Select Society, Developer, PMC or Professional.",
    detail:
      "Your role determines the workspace and information you can access.",
    icon: UsersRound,
  },
  {
    title: "Create Your Profile",
    text: "Registration opens after our checks — start with your society's feasibility first.",
    detail:
      "Public registration is currently closed while production acceptance checks are completed. Your feasibility check and document dashboard work today.",
    icon: ClipboardCheck,
  },
  {
    title: "Explore Your Workspace",
    text: "Find the tools relevant to your redevelopment journey.",
    detail:
      "Societies request feasibility and prepare opportunities. Developers and PMCs discover briefs. Professionals manage their supported services.",
    icon: Compass,
  },
  {
    title: "Connect & Move Forward",
    text: "Express interest and review received responses.",
    detail:
      "Keep your opportunity and interest activity together. An expression of interest is not a proposal or a selection.",
    icon: Layers3,
  },
];
const audiences = [
  {
    id: "society",
    title: "For Societies",
    text: "Your society's redevelopment, guided end to end — start with a feasibility check.",
    icon: Building2,
  },
  {
    id: "developer",
    title: "For Developers",
    text: "See published society briefs and express interest — the NIRMAQ team makes the introduction.",
    icon: BriefcaseBusiness,
  },
  {
    id: "pmc",
    title: "For PMCs",
    text: "Bring project management expertise to societies the team is guiding.",
    icon: ClipboardCheck,
  },
  {
    id: "other",
    title: "For Professionals",
    text: "Introduce your practice — architects, advocates and specialists the team calls on.",
    icon: UsersRound,
  },
];
export function RenovaHome() {
  const [step, setStep] = useState(0);
  const [showIntroVideo, setShowIntroVideo] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);

  // While the intro-video overlay is open: Esc closes it and the page
  // behind it does not scroll. The <video> element only exists while
  // the overlay is open, so closing also stops playback, and the
  // homepage still loads with zero video elements.
  useEffect(() => {
    if (!showIntroVideo) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowIntroVideo(false);
    };
    document.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [showIntroVideo]);
  return (
    <div className="renova-experience renova-home-reference">
      <ExperienceHeader />
      <main id="main-content">
        <section
          className="experience-hero experience-container"
          aria-labelledby="home-title"
        >
          <div className="experience-hero-copy">
            <span className="experience-eyebrow">{BRAND_NAME}</span>
            <h1 id="home-title">
              Redevelopment,
              <br />
              <em>Reimagined.</em>
            </h1>
            <p>
              NIRMAQ is an independent redevelopment consultant —
              coordinating between your housing society and the developers,
              and guiding you from the first feasibility look to the right
              match.
            </p>
            <div className="experience-hero-actions">
              <Link className="experience-button" href="/get-started">
                Get Started <ArrowRight size={18} />
              </Link>
              <button
                type="button"
                className="experience-discover"
                onClick={() => {
                  setVideoReady(false);
                  setVideoFailed(false);
                  setShowIntroVideo(true);
                }}
              >
                <span aria-hidden="true">▶</span> Discover How It Works
              </button>
            </div>
            <p className="experience-hero-note">
              A clearer beginning. A connected journey.
            </p>
          </div>
          <div
            className="experience-tower"
            role="img"
            aria-label="A premium Mumbai residential tower transforming from blueprint into reality"
          ></div>
          <nav
            className="experience-stakeholder-bar"
            aria-label="Explore by role"
          >
            <Link href="/societies">
              <Building2 size={20} /> Housing Societies
            </Link>
            <Link href="/developers">
              <BriefcaseBusiness size={20} /> Developers
            </Link>
            <Link href="/professionals/pmcs">
              <ClipboardCheck size={20} /> PMCs
            </Link>
            <Link href="/professionals">
              <UsersRound size={20} /> Professionals
            </Link>
          </nav>
        </section>
        <section
          className="experience-section experience-container"
          id="how-it-works"
        >
          <div className="experience-section-heading">
            <span className="experience-eyebrow">A CLEAR PATH FORWARD</span>
            <h2>How NIRMAQ Works</h2>
            <p>Four simple steps. One connected ecosystem.</p>
          </div>
          <div className="experience-steps" aria-label="Redevelopment journey">
            {steps.map((item, index) => (
              <button
                key={item.title}
                aria-pressed={step === index}
                aria-controls="step-explanation"
                className={step === index ? "is-active" : ""}
                onClick={() => setStep(index)}
              >
                <span className="experience-step-number">0{index + 1}</span>
                <item.icon size={25} />
                <h3>{item.title}</h3>
                <p>{item.text}</p>
              </button>
            ))}
          </div>
          <p
            className="experience-step-detail"
            id="step-explanation"
            aria-live="polite"
          >
            <strong>{steps[step].title}.</strong> {steps[step].detail}
          </p>
        </section>
        <section
          className="experience-section experience-container"
          id="who-for"
        >
          <div className="experience-section-heading">
            <span className="experience-eyebrow">YOUR ROLE. YOUR JOURNEY.</span>
            <h2>Who Is NIRMAQ For?</h2>
          </div>
          <div className="experience-audiences">
            {audiences.map((item) => (
              <Link
                key={item.id}
                href="/get-started"
                className="experience-audience"
              >
                <span className="experience-icon">
                  <item.icon size={26} />
                </span>
                <h3>{item.title}</h3>
                <p>{item.text}</p>
                <span>
                  Start here <ArrowRight size={16} />
                </span>
              </Link>
            ))}
          </div>
        </section>
        <section
          id="feasibility"
          className="experience-feasibility experience-container"
        >
          <div>
            <span className="experience-eyebrow">
              FOR YOUR SOCIETY’S NEXT CHAPTER
            </span>
            <h2>Get Your Society Feasibility</h2>
            <p>
              Start with your society and property information. Request an
              assessment from the NIRMAQ team to understand the next steps.
            </p>
            <p>
              Feasibility requires professional review. No automated development
              potential or financial projections are promised.
            </p>
            <Link
              className="experience-button"
              href="/feasibility-check"
            >
              Get Your Society Feasibility <ArrowRight size={17} />
            </Link>
            <Link
              className="experience-text-link"
              href="/contact?subject=Society%20feasibility"
            >
              Prefer to talk first? Raise an enquiry →
            </Link>
          </div>
          <div className="experience-feasibility-outline" aria-hidden="true">
            <Building2 size={92} strokeWidth={1} />
            <span>INFORMATION → REVIEW → NEXT STEPS</span>
          </div>
        </section>
        <section
          className="experience-section experience-container"
          id="why-renova"
        >
          <div className="experience-section-heading">
            <span className="experience-eyebrow">
              LESS CONFUSION. MORE CLARITY.
            </span>
            <h2>Why NIRMAQ?</h2>
          </div>
          <div className="experience-benefits">
            {[
              {
                title: "Guidance, not just listings",
                text: "NIRMAQ guides your society through every step — the platform is the tool, the team does the guiding.",
                icon: Compass,
              },
              {
                title: "One team, both sides",
                text: "Societies and developers come through the same team, so nothing gets lost between them.",
                icon: UsersRound,
              },
              {
                title: "Nothing promised without review",
                text: "No figures or promises without professional review — a feasibility check is a first look, never a commitment.",
                icon: ShieldCheck,
              },
            ].map((item) => (
              <article key={item.title}>
                <item.icon size={25} />
                <h3>{item.title}</h3>
                <p>{item.text}</p>
              </article>
            ))}
          </div>
        </section>
        <section className="experience-about experience-container" id="about">
          <div>
            <h2>About NIRMAQ</h2>
          </div>
          <div>
            <p>
              NIRMAQ brings housing societies, developers, PMCs and
              redevelopment professionals into one connected platform, with a
              clearer path from discovery to the next step.
            </p>
            <div className="experience-founder">
              <span className="experience-founder-mark" aria-hidden="true">
                AP
              </span>
              <div>
                <strong>Aziz Parihar</strong>
                <span>Founder</span>
              </div>
            </div>
          </div>
          <div className="experience-founder-note">
            <span className="experience-eyebrow">
              FOUNDER&rsquo;S THOUGHT
            </span>
            <p>
              With over 12 years of experience in the real estate and
              construction industry, I, Aziz Parihar, Founder of NIRMAQ,
              bring technical knowledge, practical experience and industry
              understanding to redevelopment. A Diploma in Engineering
              professional, I spent the first 7 years of my career in
              construction — site execution, project coordination and
              operations — followed by 5 years in redevelopment across
              BMC, SRA and MHADA schemes.
            </p>
            <p>
              My journey has covered business development, society
              coordination, developer interactions and feasibility — and I
              have seen the challenges societies face in choosing the right
              developers.
            </p>
            <p>
              This inspired me to create NIRMAQ — one ecosystem bringing
              societies, developers, PMCs, architects, legal experts and
              professionals together. My vision is to make redevelopment
              simpler, more accessible and transparent. For me, NIRMAQ is
              more than a business venture; it is a vision shaped by years
              of experience.
            </p>
            <p className="experience-founder-note-sign">
              — Aziz Parihar, Founder, NIRMAQ
            </p>
          </div>
        </section>
        <section
          className="experience-section experience-container experience-contact-section"
          id="contact"
        >
          <div className="experience-section-heading">
            <span className="experience-eyebrow">LET’S TALK</span>
            <h2>Start with a conversation.</h2>
            <p>
              Have a society, opportunity or professional service in mind? Send
              the NIRMAQ team an enquiry.
            </p>
          </div>
          <ContactForm />
        </section>
      </main>
      <ExperienceFooter />
      {showIntroVideo && (
        <div
          className="experience-video-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="How NIRMAQ works — intro video"
          onClick={() => setShowIntroVideo(false)}
        >
          <div
            className="experience-video-frame"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className="experience-video-close"
              onClick={() => setShowIntroVideo(false)}
              aria-label="Close video"
            >
              <X size={20} />
            </button>
            <video
              src={INTRO_VIDEO_SRC}
              poster="/homepage/hero-composite-desktop.webp"
              preload="metadata"
              controls={videoReady}
              playsInline
              autoPlay
              onCanPlay={() => setVideoReady(true)}
              onError={() => setVideoFailed(true)}
            />
            {!videoReady && !videoFailed && (
              <p className="experience-video-loading" role="status">
                Loading video…
              </p>
            )}
            {videoFailed && (
              <p className="experience-video-loading" role="status">
                The video could not be loaded. Please try again later.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

