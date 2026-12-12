import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';
export const metadata: Metadata = { title: 'VENDORA — Your Business. Your Store. Your World.', description: 'A new home for ambitious businesses.' };
export default function Layout({ children }: Readonly<{children: React.ReactNode}>) { return <html lang="en"><body><header className="header"><Link className="brand" href="/"><span className="brand-mark">V</span> VENDORA<span className="brand-dot">.</span></Link><nav><Link href="/#vision">Our vision</Link><Link href="/login">Sign in</Link><Link className="nav-cta" href="/signup">Get started <span>↗</span></Link></nav></header>{children}<footer><span className="brand footer-brand"><span className="brand-mark">V</span> VENDORA<span className="brand-dot">.</span></span><span>Your Business. Your Store. Your World.</span><span>© {new Date().getFullYear()} Vendora</span></footer></body></html>; }
