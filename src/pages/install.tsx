import type { GetServerSideProps } from "next";
import fs from "node:fs/promises";
import path from "node:path";
import Head from "next/head";
import { useEffect, useRef, useState } from "react";
import {
  FiAlertCircle,
  FiCheckCircle,
  FiDatabase,
  FiGlobe,
  FiLock,
  FiPackage,
  FiPlay,
  FiRefreshCw,
  FiServer,
  FiSettings,
} from "react-icons/fi";
import {
  getDatabaseReadiness,
  getInstallationStatus,
  type DatabaseReadiness,
  type InstallationStatus,
} from "@/lib/install/status";
import {
  getLicenseConnectionPreview,
  getProductCode,
  type LicenseConnectionPreview,
} from "@/lib/license/client";
import {
  INSTALLATION_COMPLETE_COOKIE,
  getLicenseSessionSecret,
  signInstallationCompleteSession,
} from "@/lib/license/session";
import WocsolSupportWidget from "@/components/WocsolSupportWidget";
import styles from "./install.module.css";

type InstallPageProps = {
  readiness: DatabaseReadiness;
  status: InstallationStatus;
  connection: LicenseConnectionPreview;
  handoffPending: boolean;
};

type InstallerToast = {
  tone: "success" | "error";
  message: string;
};

const installationCookieMaxAge = 60 * 60 * 24 * 365;
const installProgressStages = [
  "Verifying activated license and installation identity.",
  "Authorizing secure payload download from WOCSOL.",
  "Downloading encrypted application payload.",
  "Checking payload checksum and signature.",
  "Decrypting and extracting final application files.",
  "Importing installer.sql and creating the administrator.",
  "Preparing final application handoff.",
];

function serializeCookie(name: string, value: string, maxAge: number) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];

  if (process.env.NODE_ENV === "production") {
    parts.push("Secure");
  }

  return parts.join("; ");
}

async function isDeferredFinalizationPending() {
  try {
    const statusPath = path.join(
      process.cwd(),
      ".wocsol",
      "runtime",
      "deferred-finalization-status.json",
    );
    const rawStatus = await fs.readFile(statusPath, "utf8");
    const status = JSON.parse(rawStatus) as { status?: string };

    return status.status === "pending";
  } catch {
    return false;
  }
}

export const getServerSideProps: GetServerSideProps<InstallPageProps> = async ({
  req,
  res,
}) => {
  const [status, readiness, connection] = await Promise.all([
    getInstallationStatus(),
    getDatabaseReadiness(),
    getLicenseConnectionPreview(req.headers),
  ]);
  const handoffPending = status.complete ? await isDeferredFinalizationPending() : false;

  if (status.complete && !handoffPending) {
    const secret = getLicenseSessionSecret();

    if (secret) {
      const marker = await signInstallationCompleteSession(
        {
          status: "complete",
          productCode: getProductCode(),
          installedAt: new Date().toISOString(),
        },
        secret,
      );

      res.setHeader(
        "Set-Cookie",
        serializeCookie(INSTALLATION_COMPLETE_COOKIE, marker, installationCookieMaxAge),
      );
    }

    return {
      redirect: {
        destination: "/",
        permanent: false,
      },
    };
  }

  return { props: { readiness, status, connection, handoffPending } };
};

function getServerStatus(connection: LicenseConnectionPreview) {
  if (!connection.licenseServerConfigured) {
    return "Not configured";
  }

  return connection.licenseServerReachable ? "Connected" : "Unreachable";
}

function wait(milliseconds: number) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

async function finalApplicationIsReady() {
  const verify = await fetch(`/api/wocsol/verify?ready=${Date.now()}`, {
    cache: "no-store",
    headers: { Accept: "application/json" },
  });

  if (!verify.ok) {
    return false;
  }

  const verifyPayload = await verify.json().catch(() => null);

  if (!verifyPayload?.success) {
    return false;
  }

  const home = await fetch(`/?wocsol_ready=${Date.now()}`, {
    cache: "no-store",
    headers: { Accept: "text/html" },
  });

  if (!home.ok) {
    return false;
  }

  try {
    return new URL(home.url).pathname === "/";
  } catch {
    return false;
  }
}

export default function Install({
  readiness,
  status,
  connection,
  handoffPending,
}: InstallPageProps) {
  const [dbReadiness, setDbReadiness] = useState(readiness);
  const [dbHost, setDbHost] = useState(readiness.host || "localhost");
  const [dbPort, setDbPort] = useState(readiness.port || "3306");
  const [dbName, setDbName] = useState(readiness.database || "");
  const [dbUser, setDbUser] = useState("");
  const [dbPassword, setDbPassword] = useState("");
  const [testedDatabaseSignature, setTestedDatabaseSignature] = useState("");
  const [adminName, setAdminName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [adminPhone, setAdminPhone] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [installing, setInstalling] = useState(handoffPending);
  const [testingDb, setTestingDb] = useState(false);
  const [installMessage, setInstallMessage] = useState("");
  const [installProgressMessage, setInstallProgressMessage] = useState(
    handoffPending ? "Finalizing the application. This page will open the home page automatically." : "",
  );
  const [installProgressValue, setInstallProgressValue] = useState(handoffPending ? 100 : 0);
  const [installProgressStage, setInstallProgressStage] = useState(
    handoffPending ? installProgressStages.length - 1 : 0,
  );
  const [toast, setToast] = useState<InstallerToast | null>(null);
  const adminSectionRef = useRef<HTMLDivElement | null>(null);
  const database = {
    host: dbHost,
    port: dbPort,
    user: dbUser,
    password: dbPassword,
    database: dbName,
  };
  const currentDatabaseSignature = JSON.stringify(database);
  const databaseFieldsComplete = Boolean(dbHost.trim() && dbUser.trim() && dbName.trim());
  const adminFieldsComplete = Boolean(
    adminName.trim() &&
      adminEmail.trim() &&
      adminPassword.trim().length >= 8,
  );
  const canInstall =
    databaseFieldsComplete &&
    testedDatabaseSignature === currentDatabaseSignature &&
    dbReadiness.readyForFreshInstall &&
    adminFieldsComplete &&
    !installing;
  const needsDatabaseRetest =
    databaseFieldsComplete && testedDatabaseSignature !== currentDatabaseSignature;

  useEffect(() => {
    if (!installing) {
      setInstallProgressValue(0);
      setInstallProgressStage(0);
      return;
    }

    setInstallProgressValue(8);
    setInstallProgressStage(0);

    const interval = window.setInterval(() => {
      setInstallProgressValue((current) => {
        if (current >= 94) {
          return current;
        }

        const increment = current < 42 ? 7 : current < 72 ? 5 : 2;
        const next = Math.min(current + increment, 94);
        const stageIndex = Math.min(
          installProgressStages.length - 1,
          Math.floor((next / 100) * installProgressStages.length),
        );
        setInstallProgressStage(stageIndex);
        setInstallProgressMessage(installProgressStages[stageIndex]);
        return next;
      });
    }, 950);

    return () => window.clearInterval(interval);
  }, [installing]);

  useEffect(() => {
    if (!handoffPending) {
      return;
    }

    let cancelled = false;

    async function waitForFinalApplication() {
      setInstalling(true);
      setInstallProgressValue(100);
      setInstallProgressStage(installProgressStages.length - 1);
      setInstallProgressMessage(
        "Finalizing the application. This page will open the home page automatically.",
      );

      for (let attempt = 0; attempt < 240; attempt += 1) {
        if (await finalApplicationIsReady().catch(() => false)) {
          window.location.replace("/");
          return;
        }

        if (cancelled) {
          return;
        }

        setInstallProgressMessage(
          `Finalizing the application. Waiting for the final server to become ready (${attempt + 1}).`,
        );
        await wait(1500);
      }

      if (!cancelled) {
        setInstallMessage(
          "Installation finished, but the final application did not respond yet. Keep this page open and refresh once the dev server is ready.",
        );
        setInstallProgressMessage("");
        setInstalling(false);
      }
    }

    void waitForFinalApplication();

    return () => {
      cancelled = true;
    };
  }, [handoffPending]);

  useEffect(() => {
    if (
      testedDatabaseSignature &&
      testedDatabaseSignature !== currentDatabaseSignature &&
      toast?.tone === "success"
    ) {
      setToast(null);
    }
  }, [currentDatabaseSignature, testedDatabaseSignature, toast?.tone]);

  async function testDatabase() {
    setTestingDb(true);
    setInstallMessage("");
    setInstallProgressMessage("");
    setToast(null);

    try {
      const response = await fetch("/api/install/test-db", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ database }),
      });
      const readinessResult = (await response.json()) as DatabaseReadiness;
      setDbReadiness(readinessResult);
      setTestedDatabaseSignature(currentDatabaseSignature);

      if (response.ok && readinessResult.readyForFreshInstall) {
        setToast({
          tone: "success",
          message: "Database connected and empty. Continue with first administrator details.",
        });
        window.setTimeout(() => {
          adminSectionRef.current?.scrollIntoView({
            behavior: "smooth",
            block: "start",
          });
        }, 120);
      } else {
        setToast({
          tone: "error",
          message: readinessResult.message || "Database is not ready for installation.",
        });
      }
    } catch {
      setInstallMessage("The database check could not be completed.");
      setToast({
        tone: "error",
        message: "The database check could not be completed.",
      });
    } finally {
      setTestingDb(false);
    }
  }

  async function runInstallation(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setInstalling(true);
    setInstallMessage("");
    setToast(null);
    setInstallProgressMessage(
      "Verifying license, authorizing payload, importing SQL, and preparing final app files.",
    );

    try {
      const response = await fetch("/api/install/run", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          name: adminName,
          email: adminEmail,
          phone: adminPhone,
          password: adminPassword,
          database,
        }),
      });
      const data = await response.json();

      if (!response.ok || !data.success) {
        setInstallMessage(data?.message || "Installation failed.");
        setInstallProgressMessage("");
        setInstalling(false);
        return;
      }

      setInstallProgressValue(100);
      setInstallProgressStage(installProgressStages.length - 1);
      setInstallProgressMessage("Finalizing the application. This page will open the home page automatically.");

      for (let attempt = 0; attempt < 240; attempt += 1) {
        if (await finalApplicationIsReady().catch(() => false)) {
          window.location.replace("/");
          return;
        }

        setInstallProgressMessage(
          `Finalizing the application. Waiting for the final server to become ready (${attempt + 1}).`,
        );
        await wait(1500);
      }

      setInstallMessage("Installation finished, but the final application did not respond yet. Keep this page open and refresh once the dev server is ready.");
      setInstallProgressMessage("");
      setInstalling(false);
    } catch {
      setInstallMessage("The installation request could not be completed.");
      setInstallProgressMessage("");
      setInstalling(false);
    }
  }

  return (
    <>
      <Head>
        <title>Application Setup | WOCSOL</title>
        <meta name="robots" content="noindex, nofollow" />
      </Head>

      <div className={styles.page} data-wocsol-standalone="true">
        <header className={styles.brandBar}>
          <a href="https://wocsol.com/" target="_blank" rel="noopener noreferrer">
            <span className={styles.brandMark}>W</span>
            <span>
              <strong>WOCSOL</strong>
              <small>Licensed Application</small>
            </span>
          </a>
        </header>

        <main className={styles.content}>
          <section className={styles.card} aria-labelledby="install-title">
            <div className={styles.heading}>
              <span className={styles.icon}>
                <FiSettings aria-hidden="true" size={24} />
              </span>
              <div>
                <p className={styles.eyebrow}>Final setup</p>
                <h1 id="install-title">Complete installation</h1>
                <p>Connect an empty database and create the first administrator.</p>
              </div>
            </div>

            <dl className={styles.installationContext}>
              <div>
                <dt>
                  <FiGlobe aria-hidden="true" />
                  Domain
                </dt>
                <dd title={connection.domain}>
                  {connection.domain || "Not detected"}
                </dd>
              </div>
              <div>
                <dt>
                  <FiPackage aria-hidden="true" />
                  Product
                </dt>
                <dd title={connection.productCode}>{connection.productCode}</dd>
              </div>
              <div>
                <dt>
                  <FiServer aria-hidden="true" />
                  License server
                </dt>
                <dd>
                  <span
                    className={styles.serverStatus}
                    data-status={connection.licenseServerStatus}
                  >
                    <span aria-hidden="true" />
                    {getServerStatus(connection)}
                  </span>
                </dd>
              </div>
              <div>
                <dt>
                  <FiSettings aria-hidden="true" />
                  App version
                </dt>
                <dd>{connection.appVersion}</dd>
              </div>
            </dl>

            <div className={styles.installGrid}>
              <aside className={styles.guidancePanel}>
                <div className={styles.nextSteps}>
                  <p className={styles.panelEyebrow}>How setup works</p>
                  <h2>Complete these steps in order</h2>
                  <ol>
                    <li>Fill the database fields on the right.</li>
                    <li>Click Test database to confirm the connection and empty schema.</li>
                    <li>Fill the first administrator details.</li>
                    <li>Click Install application when the button becomes active.</li>
                  </ol>
                </div>

                <div className={styles.setupSection}>
                  <div className={styles.sectionHeading}>
                    <div>
                      <span>Installation progress</span>
                      <strong>Setup status</strong>
                    </div>
                  </div>

                  <div className={styles.statusList}>
                    <div className={styles.statusItem} data-state="ready">
                      <span className={styles.statusIcon}>
                        <FiCheckCircle aria-hidden="true" size={21} />
                      </span>
                      <div>
                        <strong>License activation</strong>
                        <span>Complete</span>
                      </div>
                    </div>

                    <div
                      className={styles.statusItem}
                      data-state={dbReadiness.reachable ? "ready" : "pending"}
                    >
                      <span className={styles.statusIcon}>
                        {dbReadiness.reachable ? (
                          <FiDatabase aria-hidden="true" size={21} />
                        ) : (
                          <FiAlertCircle aria-hidden="true" size={21} />
                        )}
                      </span>
                      <div>
                        <strong>Database connection</strong>
                        <span>
                          {dbReadiness.reachable
                            ? "Connected"
                            : dbReadiness.configured
                              ? "Connection failed"
                              : "Needs test"}
                        </span>
                      </div>
                    </div>

                    <div
                      className={styles.statusItem}
                      data-state={dbReadiness.readyForFreshInstall ? "ready" : "pending"}
                    >
                      <span className={styles.statusIcon}>
                        {dbReadiness.readyForFreshInstall ? (
                          <FiCheckCircle aria-hidden="true" size={21} />
                        ) : (
                          <FiAlertCircle aria-hidden="true" size={21} />
                        )}
                      </span>
                      <div>
                        <strong>Fresh database</strong>
                        <span>
                          {dbReadiness.tableCount === null
                            ? "Not checked"
                            : dbReadiness.readyForFreshInstall
                              ? "Empty and ready"
                              : `${dbReadiness.tableCount} table${dbReadiness.tableCount === 1 ? "" : "s"} found`}
                        </span>
                      </div>
                    </div>

                    <div
                      className={styles.statusItem}
                      data-state={installing ? "running" : "pending"}
                    >
                      <span className={styles.statusIcon}>
                        {installing ? (
                          <span className={styles.statusSpinner} aria-hidden="true" />
                        ) : (
                          <FiSettings aria-hidden="true" size={21} />
                        )}
                      </span>
                      <div>
                        <strong>Application installation</strong>
                        <span>{installing ? "Running" : "Pending"}</span>
                      </div>
                    </div>
                  </div>

                  <p className={styles.statusMessage}>{dbReadiness.message || status.message}</p>

                  <dl className={styles.dbDetails}>
                    <div>
                      <dt>Database host</dt>
                      <dd>
                        {dbReadiness.host
                          ? `${dbReadiness.host}:${dbReadiness.port}`
                          : "Missing"}
                      </dd>
                    </div>
                    <div>
                      <dt>Database name</dt>
                      <dd>{dbReadiness.database || "Missing"}</dd>
                    </div>
                    <div>
                      <dt>Tables found</dt>
                      <dd>{dbReadiness.tableCount ?? "Not checked"}</dd>
                    </div>
                  </dl>
                </div>
              </aside>

              <form className={styles.form} onSubmit={runInstallation}>
                <div className={styles.formBlock}>
                  <div className={styles.formTitle}>
                    <FiDatabase aria-hidden="true" size={17} />
                    <div>
                      <strong>Database connection</strong>
                      <small>Fill these fields first, then test the connection.</small>
                    </div>
                  </div>

                  <div className={styles.fields}>
                    <label className={styles.field}>
                      <span>Host</span>
                      <input
                        type="text"
                        value={dbHost}
                        onChange={(event) => setDbHost(event.target.value)}
                        autoComplete="off"
                        required
                      />
                    </label>

                    <label className={styles.field}>
                      <span>Port</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={dbPort}
                        onChange={(event) => setDbPort(event.target.value)}
                        autoComplete="off"
                        required
                      />
                    </label>

                    <label className={styles.field}>
                      <span>Database name</span>
                      <input
                        type="text"
                        value={dbName}
                        onChange={(event) => setDbName(event.target.value)}
                        autoComplete="off"
                        required
                      />
                    </label>

                    <label className={styles.field}>
                      <span>Database user</span>
                      <input
                        type="text"
                        value={dbUser}
                        onChange={(event) => setDbUser(event.target.value)}
                        autoComplete="username"
                        required
                      />
                    </label>

                    <label className={styles.fieldFull}>
                      <span>Database password</span>
                      <input
                        type="password"
                        value={dbPassword}
                        onChange={(event) => setDbPassword(event.target.value)}
                        autoComplete="current-password"
                      />
                    </label>
                  </div>

                  <button
                    className={styles.secondaryButton}
                    type="button"
                    onClick={testDatabase}
                    disabled={!databaseFieldsComplete || testingDb || installing}
                  >
                    {testingDb ? (
                      <span className={styles.spinner} aria-hidden="true" />
                    ) : (
                      <FiRefreshCw aria-hidden="true" size={16} />
                    )}
                    {testingDb ? "Testing database..." : "Test database"}
                  </button>

                  {testingDb ? (
                    <div className={styles.inlineProgress} role="status" aria-live="polite">
                      <div className={styles.progressBar}>
                        <span />
                      </div>
                      <p>Checking database credentials and empty schema.</p>
                    </div>
                  ) : (
                    <p className={styles.inlineHelp}>
                      The install button unlocks after this database test passes.
                    </p>
                  )}

                  {toast ? (
                    <div className={styles.toast} data-tone={toast.tone} role="status">
                      {toast.tone === "success" ? (
                        <FiCheckCircle aria-hidden="true" size={18} />
                      ) : (
                        <FiAlertCircle aria-hidden="true" size={18} />
                      )}
                      <span>{toast.message}</span>
                    </div>
                  ) : null}
                </div>

                <div className={styles.formBlock} ref={adminSectionRef}>
                  <div className={styles.formTitle}>
                    <FiLock aria-hidden="true" size={17} />
                    <div>
                      <strong>First administrator</strong>
                      <small>These details create the first admin account.</small>
                    </div>
                  </div>

                  <div className={styles.fields}>
                    <label className={styles.field}>
                      <span>Name</span>
                      <input
                        type="text"
                        value={adminName}
                        onChange={(event) => setAdminName(event.target.value)}
                        autoComplete="name"
                        required
                      />
                    </label>

                    <label className={styles.field}>
                      <span>Email</span>
                      <input
                        type="email"
                        value={adminEmail}
                        onChange={(event) => setAdminEmail(event.target.value)}
                        autoComplete="email"
                        required
                      />
                    </label>

                    <label className={styles.field}>
                      <span>Phone</span>
                      <input
                        type="tel"
                        value={adminPhone}
                        onChange={(event) => setAdminPhone(event.target.value)}
                        autoComplete="tel"
                      />
                    </label>

                    <label className={styles.field}>
                      <span>Password</span>
                      <input
                        type="password"
                        value={adminPassword}
                        onChange={(event) => setAdminPassword(event.target.value)}
                        autoComplete="new-password"
                        minLength={8}
                        required
                      />
                    </label>
                  </div>
                </div>

                {installMessage ? (
                  <p className={styles.message} role="status">
                    {installMessage}
                  </p>
                ) : null}

                {needsDatabaseRetest && !installing ? (
                  <p className={styles.message} role="status">
                    Test the database again after changing connection fields.
                  </p>
                ) : null}

                {dbReadiness.readyForFreshInstall && !adminFieldsComplete && !installing ? (
                  <p className={styles.inlineHelp}>
                    Fill name, email, and an 8-character password to unlock installation.
                  </p>
                ) : null}

                <button className={styles.submitButton} type="submit" disabled={!canInstall}>
                  {installing ? (
                    <span className={styles.spinner} aria-hidden="true" />
                  ) : (
                    <FiPlay aria-hidden="true" size={17} />
                  )}
                  {installing ? "Installing application..." : "Install application"}
                </button>

                {installing ? (
                  <div className={styles.progressPanel} role="status" aria-live="polite">
                    <div className={styles.progressHeader}>
                      <span className={styles.largeSpinner} aria-hidden="true" />
                      <strong>Secure installation in progress</strong>
                    </div>
                    <div className={styles.progressBar}>
                      <span style={{ width: `${installProgressValue}%` }} />
                    </div>
                    <p>{installProgressMessage || installProgressStages[installProgressStage]}</p>
                    <ul>
                      {installProgressStages.map((stage, index) => (
                        <li
                          key={stage}
                          data-state={
                            index < installProgressStage
                              ? "complete"
                              : index === installProgressStage
                                ? "running"
                                : "pending"
                          }
                        >
                          {stage}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </form>
            </div>
          </section>
        </main>

        <WocsolSupportWidget position="right" />

        <div className={styles.credit}>
          Design &amp; Development by{" "}
          <a href="https://wocsol.com/" target="_blank" rel="noopener noreferrer">
            WOCSOL
          </a>
        </div>
      </div>
    </>
  );
}
