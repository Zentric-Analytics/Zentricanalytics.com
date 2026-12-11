import Link from 'next/link';

const companyLinks = [
  ['/about', 'About'],
  ['/services', 'Services'],
  ['/careers', 'Careers'],
  ['/contact', 'Contact'],
] as const;

const capabilityLinks = [
  'Software Engineering',
  'Artificial Intelligence',
  'Data & Analytics',
  'Cloud & Infrastructure',
  'Research & Innovation',
  'Emerging Technologies',
] as const;

const resourceLinks = [
  ['/privacy', 'Privacy Policy'],
  ['/terms', 'Terms & Conditions'],
  ['/contact', 'Contact Us'],
] as const;

const socialLinks = [
  {
    label: 'TikTok',
    href: 'https://www.tiktok.com/@zentricanalytics_ng',
    path: 'M19.589 6.686a4.793 4.793 0 0 1-3.77-4.245V2h-3.445v13.672a2.896 2.896 0 0 1-5.201 1.752 2.896 2.896 0 0 1 2.31-4.64c.3 0 .59.047.862.13V9.4a6.33 6.33 0 0 0-.862-.053 6.34 6.34 0 0 0-6.34 6.34 6.34 6.34 0 0 0 6.34 6.34 6.34 6.34 0 0 0 6.34-6.34V8.75a8.1 8.1 0 0 0 4.73 1.51V6.815c-.326 0-.65-.043-.963-.129Z',
  },
  {
    label: 'YouTube',
    href: 'https://youtube.com/@zentricanalytics_ng',
    path: 'M23.498 6.186a3.016 3.016 0 0 0-2.122-2.135C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.506A3.016 3.016 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.121 2.135c1.872.506 9.377.506 9.377.506s7.505 0 9.376-.506a3.016 3.016 0 0 0 2.122-2.135C24 15.93 24 12 24 12s0-3.93-.502-5.814ZM9.545 15.568V8.432L15.818 12l-6.273 3.568Z',
  },
  {
    label: 'X (Twitter)',
    href: 'https://x.com/zentricanalytic',
    path: 'M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.64 7.584H.47l8.6-9.835L0 1.153h7.594l5.243 6.932 6.064-6.932Zm-1.29 19.49h2.039L6.486 3.24H4.298l13.313 17.404Z',
  },
] as const;

const footerLinkClasses =
  'w-fit rounded-sm py-0.5 text-sm font-normal leading-5 text-white/75 transition-colors duration-200 hover:text-accent';

function FooterLink({ href, label }: { href: string; label: string }) {
  return (
    <Link className={footerLinkClasses} href={href}>
      {label}
    </Link>
  );
}

function FooterHeading({ children }: { children: React.ReactNode }) {
  return <h3 className="text-sm font-semibold tracking-[-0.01em] text-white">{children}</h3>;
}

export function SiteFooter() {
  return (
    <footer className="bg-brand text-white" aria-label="Site footer">
      <div className="za-container-wide py-7 sm:py-8">
        <div className="grid gap-5 sm:grid-cols-2 sm:gap-x-8 sm:gap-y-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.7fr)_minmax(0,0.95fr)_minmax(0,0.8fr)] lg:gap-x-10">
          <section aria-labelledby="footer-company-overview" className="min-w-0">
            <h2
              id="footer-company-overview"
              className="zentric-wordmark text-white"
            >
              Zentric Analytics
            </h2>
            <p className="mt-3 max-w-xs text-sm leading-[1.55] text-white/75">
              Engineering reliable software, artificial intelligence, data platforms, and research-driven technology solutions for organizations building the future.
            </p>
            <nav aria-label="Follow us" className="mt-4">
              <FooterHeading>Follow us</FooterHeading>
              <ul className="mt-2 flex flex-wrap items-center gap-2">
                {socialLinks.map(({ label, href, path }) => (
                  <li key={href}>
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Zentric Analytics on ${label} (opens in a new tab)`}
                      title={label}
                      className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/25 text-white transition-colors duration-200 hover:border-accent hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                    >
                      <svg viewBox="0 0 24 24" fill="currentColor" className="h-5 w-5" aria-hidden="true" focusable="false">
                        <path d={path} fillRule="evenodd" />
                      </svg>
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          </section>

          <nav aria-label="Company" className="min-w-0">
            <FooterHeading>Company</FooterHeading>
            <div className="mt-3 flex flex-col gap-1">
              {companyLinks.map(([href, label]) => (
                <FooterLink key={href} href={href} label={label} />
              ))}
            </div>
          </nav>

          <nav aria-label="Capabilities" className="min-w-0">
            <FooterHeading>Capabilities</FooterHeading>
            <div className="mt-3 flex flex-col gap-1">
              {capabilityLinks.map((label) => (
                <FooterLink key={label} href="/services" label={label} />
              ))}
            </div>
          </nav>

          <nav aria-label="Resources" className="min-w-0">
            <FooterHeading>Resources</FooterHeading>
            <div className="mt-3 flex flex-col gap-1">
              {resourceLinks.map(([href, label]) => (
                <FooterLink key={href} href={href} label={label} />
              ))}
              <Link className={footerLinkClasses} href="/contact#contact-form">
                Send an enquiry
              </Link>
            </div>
          </nav>
        </div>

        <div className="mt-6 flex flex-col gap-2 border-t border-white/15 pt-4 text-[13px] leading-5 text-white/70 sm:mt-6 sm:flex-row sm:items-center sm:justify-between">
          <p>© 2026 Zentric Analytics. All rights reserved.</p>
          <p>Software • Web • AI • Data Analytics • Research</p>
        </div>
      </div>
    </footer>
  );
}
