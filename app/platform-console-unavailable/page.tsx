import Link from 'next/link';

type Props = { searchParams: Promise<{ reason?: string }> };

export default async function PlatformConsoleUnavailable({ searchParams }: Props) {
  const { reason } = await searchParams;
  const missingFunctions = reason === 'database-functions';
  return <main className="auth-page">
    <section className="auth-card" role="status" aria-live="polite">
      <span className="auth-eyebrow">VENDORA PLATFORM CONTROL</span>
      <h1>Platform access cannot be verified.</h1>
      <p>{missingFunctions
        ? 'This deployment is missing the database authorization functions required by the platform console. No administrator data or controls were loaded.'
        : 'The platform authorization check could not be completed. No administrator data or controls were loaded.'}</p>
      <p>Contact the deployment administrator to verify the Supabase project, migration history and runtime configuration. Do not apply a migration until the target project is confirmed.</p>
      <Link href="/login">Return to sign in</Link>
    </section>
  </main>;
}
