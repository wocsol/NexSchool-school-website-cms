import { useEffect, useMemo, useState } from "react";

type Props = {
  position?: "left" | "right";
};

export default function WocsolSupportWidget({ position = "left" }: Props) {
  const [domain, setDomain] = useState("");

  useEffect(() => {
    if (typeof window !== "undefined") {
      setDomain(window.location.hostname);
    }
  }, []);

  const productCode =
    process.env.NEXT_PUBLIC_LICENSE_PRODUCT_CODE || "accmarkethub_project";
  const whatsappNumber =
    process.env.NEXT_PUBLIC_WOCSOL_WHATSAPP_NUMBER || "919870509430";
  const contactUrl =
    process.env.NEXT_PUBLIC_WOCSOL_CONTACT_URL || "https://wocsol.com/contact";
  const supportUrl =
    process.env.NEXT_PUBLIC_WOCSOL_SUPPORT_URL || "https://wocsol.com/support";

  const whatsappUrl = useMemo(() => {
    const message = encodeURIComponent(
      `Hello WOCSOL Support,

I purchased this product from CodeCanyon.

Product Code:
${productCode}

Installation Domain:
${domain || "Not detected"}

Please provide my license activation key.

Thank you.`,
    );

    return `https://wa.me/${whatsappNumber}?text=${message}`;
  }, [productCode, domain, whatsappNumber]);

  return (
    <>
      <div className={`wocsol-support-widget ${position}`}>
        <a
          className="wocsol-support-btn whatsapp"
          href={whatsappUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Get License Key On WhatsApp
        </a>

        <a
          className="wocsol-support-btn contact"
          href={contactUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Contact WOCSOL
        </a>

        <a
          className="wocsol-support-btn ticket"
          href={supportUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Create Ticket
        </a>
      </div>

      <style jsx>{`
        .wocsol-support-widget {
          position: fixed;
          top: 50%;
          z-index: 2147483001;
          display: flex;
          flex-direction: column;
          gap: 8px;
          transform: translateY(-50%);
        }

        .wocsol-support-widget.left {
          left: 18px;
        }

        .wocsol-support-widget.right {
          right: 18px;
        }

        .wocsol-support-btn {
          min-width: 184px;
          padding: 11px 15px;
          border-radius: 999px;
          font-size: 13px;
          font-weight: 700;
          line-height: 1;
          text-align: center;
          text-decoration: none;
          color: #ffffff;
          background: #111827;
          box-shadow: 0 10px 25px rgba(0, 0, 0, 0.22);
          transition:
            transform 0.15s ease,
            opacity 0.15s ease;
        }

        .wocsol-support-btn:hover {
          transform: translateY(-2px);
          opacity: 0.92;
        }

        .wocsol-support-btn.whatsapp {
          background: #25d366;
        }

        .wocsol-support-btn.contact {
          background: #2563eb;
        }

        .wocsol-support-btn.ticket {
          background: #7c3aed;
        }

        @media (max-width: 760px), (max-height: 720px) {
          .wocsol-support-widget {
            right: 10px !important;
            left: auto !important;
          }

          .wocsol-support-btn {
            min-width: 132px;
            padding: 9px 10px;
            font-size: 11px;
          }
        }
      `}</style>
    </>
  );
}
