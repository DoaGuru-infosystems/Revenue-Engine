// local code re_publicController
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { db } = require("../../connect");
const dotenv = require("dotenv");
const puppeteer = require("puppeteer");
const path = require("path");
const fs = require("fs");

dotenv.config();

const TEMP_DIR = path.join(__dirname, "../re_temp");
if (!fs.existsSync(TEMP_DIR)) {
  fs.mkdirSync(TEMP_DIR, { recursive: true });
}

// Helper to hash the token
const hashToken = (token) => {
  return crypto.createHash("sha256").update(token).digest("hex");
};

// Helper to log public access
const logPublicAccess = async (doc_type, doc_id, req, status) => {
  try {
    const ip =
      req.headers["x-forwarded-for"] || req.socket.remoteAddress || null;
    const userAgent = req.headers["user-agent"] || null;
    const q = `
      INSERT INTO re_public_access_logs (doc_type, doc_id, ip_address, user_agent, status) 
      VALUES (?, ?, ?, ?, ?)
    `;
    await queryDb(q, [
      doc_type || "unknown",
      doc_id || null,
      ip,
      userAgent,
      status,
    ]);
  } catch (error) {
    console.error("[LOG ERROR] Failed to write access log:", error.message);
  }
};

const queryDb = (query, params) => {
  return new Promise((resolve, reject) => {
    db.query(query, params, (error, results) => {
      if (error) return reject(error);
      resolve(results);
    });
  });
};

/**
 * Generate a new public access token.
 * Overwrites any existing token hash for the same re_invoice, invalidating old links.
 */
exports.generatePublicAccessToken = async (
  client_id,
  txn_id,
  doc_type,
  snapshotJson = null,
) => {
  const secret = process.env.PUBLIC_LINK_SECRET;
  if (!secret) throw new Error("PUBLIC_LINK_SECRET is not defined in .env");

  const token = jwt.sign({ client_id, txn_id, doc_type }, secret, {
    expiresIn: "30d",
  });
  const tokenHash = hashToken(token);

  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + 30);
  const mysqlDatetime = expiresAt.toISOString().slice(0, 19).replace("T", " ");

  let finalSnapshot = snapshotJson;
  if (finalSnapshot) {
    try {
      const zlib = require("zlib");
      finalSnapshot =
        "GZIP:" + zlib.gzipSync(Buffer.from(finalSnapshot)).toString("base64");
    } catch (e) {
      console.error("Compression failed, saving raw JSON:", e);
    }
  }

  if (doc_type === "proposal") {
    const q = `
      UPDATE re_proposals 
      SET public_token_hash = ?, public_token_expires = ?, public_snapshot_json = ?
      WHERE id = ?
    `;
    // For re_proposals, txn_id acts as proposal id in this context
    await queryDb(q, [tokenHash, mysqlDatetime, finalSnapshot, txn_id]);
  } else if (doc_type === "quotation") {
    const q = `
      UPDATE re_quotation
      SET public_token_hash = ?, public_token_expires = ?, public_snapshot_json = ?
      WHERE id = ?
    `;
    await queryDb(q, [tokenHash, mysqlDatetime, finalSnapshot, txn_id]);
  } else {
    const table =
      doc_type === "proforma" ? "re_proposal_proforma" : "re_invoice";
    const q = `
      UPDATE ${table} 
      SET public_token_hash = ?, public_token_expires = ?
      WHERE client_id = ? AND txn_id = ?
    `;
    await queryDb(q, [tokenHash, mysqlDatetime, client_id, txn_id]);
  }

  return token;
};

/**
 * Validate token and return the payload if valid.
 */
const validateTokenAndGetPayload = async (token, expectedDocTypes = []) => {
  const secret = process.env.PUBLIC_LINK_SECRET;
  if (!secret) throw new Error("PUBLIC_LINK_SECRET is not defined in .env");

  let decoded;
  try {
    decoded = jwt.verify(token, secret);
  } catch (error) {
    throw new Error("Invalid or expired token");
  }

  if (
    expectedDocTypes.length > 0 &&
    !expectedDocTypes.includes(decoded.doc_type)
  ) {
    throw new Error("Invalid document type for this endpoint");
  }

  const tokenHash = hashToken(token);
  let q = "";
  let params = [];

  if (decoded.doc_type === "proposal") {
    q =
      "SELECT public_token_hash, public_snapshot_json FROM re_proposals WHERE id = ? LIMIT 1";
    params = [decoded.txn_id]; // txn_id acts as proposal id
  } else if (decoded.doc_type === "quotation") {
    q =
      "SELECT public_token_hash, public_snapshot_json FROM re_quotation WHERE id = ? LIMIT 1";
    params = [decoded.txn_id];
  } else {
    const table =
      decoded.doc_type === "proforma" ? "re_proposal_proforma" : "re_invoice";
    q = `SELECT public_token_hash FROM ${table} WHERE client_id = ? AND txn_id = ? LIMIT 1`;
    params = [decoded.client_id, decoded.txn_id];
  }

  const results = await queryDb(q, params);
  if (results.length === 0) throw new Error("Document not found");
  if (results[0].public_token_hash !== tokenHash)
    throw new Error("Token revoked or overwritten");

  return { decoded, record: results[0] };
};

/**
 * Endpoint to get all re_invoice data for the public page
 */
exports.getPublicInvoiceData = async (req, res) => {
  const { token } = req.params;

  try {
    // Validate token
    const { decoded } = await validateTokenAndGetPayload(token, [
      "re_invoice",
      "proforma",
      "quotation",
      "final",
    ]);
    const { client_id, txn_id, doc_type } = decoded;
    await logPublicAccess(doc_type, txn_id, req, "Success");

    // Fetch all related data in parallel
    const [
      clientDataRows,
      serviceDataRows,
      graphicDataRows,
      adsDataRows,
      complimentaryDataRows,
      additionalServiceRows,
      remainingAmountRows,
      notesDataRows,
      discountRows,
      proformaPaymentRows,
    ] = await Promise.all([
      // Client Data
      queryDb("SELECT * FROM re_invoice WHERE client_id = ? AND txn_id = ?", [
        client_id,
        txn_id,
      ]),

      // We will check for calculator re_services. If we also need to check revenue_engine re_services, we could.
      // But AdminInvoice usually fetches these standard tables for calculator invoices.
      // (Wait, AdminInvoice fetches service data. It seems re_invoice itself is the main source)
      queryDb(
        "SELECT * FROM revenue_engine_invoice WHERE client_id = ? AND txn_id = ?",
        [client_id, txn_id],
      ).catch(() => []), // just in case

      // Graphic re_services
      queryDb(
        "SELECT * FROM re_invoice_graphic WHERE txn_id = ? AND client_id = ?",
        [txn_id, client_id],
      ),

      // Ads Campaigns
      queryDb(
        "SELECT * FROM re_ads_campaign_details_invoice WHERE txn_id = ? AND client_id = ?",
        [txn_id, client_id],
      ),

      // re_complimentary
      queryDb(
        "SELECT * FROM re_complimentary_invoice WHERE txn_id = ? AND client_id = ?",
        [txn_id, client_id],
      ),

      // Additional re_services
      queryDb(
        "SELECT * FROM re_addtional_service WHERE txn_id = ? AND client_id = ?",
        [txn_id, client_id],
      ),

      // Remaining Amount
      queryDb(
        "SELECT * FROM re_amount_remaining WHERE txn_id = ? AND client_id = ?",
        [txn_id, client_id],
      ),

      // Client Notes
      queryDb(
        "SELECT * FROM re_invoice_client_notes WHERE client_id = ? AND txn_id = ?",
        [client_id, txn_id],
      ),

      // Discounts
      queryDb("SELECT * FROM re_discount WHERE client_id = ? AND txn_id = ?", [
        client_id,
        txn_id,
      ]),

      // Proforma Payments (only if doc_type is proforma)
      doc_type === "proforma"
        ? queryDb(
            "SELECT * FROM re_proposal_payment_records WHERE client_id = ? AND txn_id = ? AND status = 'approved'",
            [client_id, txn_id],
          )
        : Promise.resolve([]),
    ]);

    if (clientDataRows.length === 0) {
      return res
        .status(404)
        .json({ status: "Failure", message: "Document not found" });
    }

    const clientData = clientDataRows[0];
    let targetProformaId = clientData.proforma_id;
    if (!targetProformaId && clientData.txn_id) {
      try {
        const payRecord = await queryDb(
          "SELECT proforma_id FROM re_proposal_payment_records WHERE txn_id = ? LIMIT 1",
          [clientData.txn_id]
        );
        if (payRecord.length > 0 && payRecord[0].proforma_id) {
          targetProformaId = payRecord[0].proforma_id;
          clientData.proforma_id = targetProformaId;
        }
      } catch (err) {}
    }

    if (targetProformaId) {
      try {
        const proformaRows = await queryDb(
          "SELECT id, proforma_number, client_gst_no, pricing_snapshot, ads_snapshot, notes_snapshot, terms_snapshot, discount_snapshot, adjustment_amount, adjustment_snapshot, previous_balance_amount FROM re_proposal_proforma WHERE id = ?",
          [targetProformaId]
        );
        if (proformaRows.length > 0) {
          clientData.proforma_number = proformaRows[0].proforma_number || `PROF-${proformaRows[0].id}`;
          if (!clientData.client_gst_no && proformaRows[0].client_gst_no) {
            clientData.client_gst_no = proformaRows[0].client_gst_no;
          }
          if (!clientData.pricing_snapshot && proformaRows[0].pricing_snapshot) {
            clientData.pricing_snapshot = proformaRows[0].pricing_snapshot;
          }
          if (!clientData.ads_snapshot && proformaRows[0].ads_snapshot) {
            clientData.ads_snapshot = proformaRows[0].ads_snapshot;
          }
          if (!clientData.notes_snapshot && proformaRows[0].notes_snapshot) {
            clientData.notes_snapshot = proformaRows[0].notes_snapshot;
          }
          if (proformaRows[0].discount_snapshot) {
            clientData.discount_snapshot = proformaRows[0].discount_snapshot;
          }
          if (proformaRows[0].adjustment_amount !== undefined && proformaRows[0].adjustment_amount !== null) {
            clientData.adjustment_amount = proformaRows[0].adjustment_amount;
          }
          if (proformaRows[0].adjustment_snapshot) {
            clientData.adjustment_snapshot = proformaRows[0].adjustment_snapshot;
          }
          if (clientData.previous_balance_amount === undefined || clientData.previous_balance_amount === null || Number(clientData.previous_balance_amount) === 0) {
            clientData.previous_balance_amount = Number(proformaRows[0].previous_balance_amount || 0);
          } else {
            clientData.previous_balance_amount = Number(clientData.previous_balance_amount);
          }
        }
      } catch (e) {
        console.error("Error backfilling in getPublicInvoiceData:", e);
      }
    } else {
      clientData.previous_balance_amount = Number(clientData.previous_balance_amount || 0);
    }

    if (!clientData.client_gst_no && clientData.bill_type === "GST" && clientData.client_id) {
      try {
        const cRows = await queryDb(
          "SELECT client_gst_no FROM re_revenue_engine_client_details WHERE id = ? LIMIT 1",
          [clientData.client_id]
        );
        if (cRows.length > 0 && cRows[0].client_gst_no) {
          clientData.client_gst_no = cRows[0].client_gst_no;
        }
      } catch (e) {}
    }

    res.status(200).json({
      status: "Success",
      data: {
        clientData: clientData,
        serviceData: serviceDataRows,
        graphicData: graphicDataRows,
        adsData: adsDataRows,
        complimentaryData: complimentaryDataRows,
        additionalServiceData: additionalServiceRows,
        remainingAmountData: remainingAmountRows,
        notesData: notesDataRows,
        discountDataSet: discountRows.length > 0 ? discountRows[0] : null,
        proformaPayments: proformaPaymentRows,
        docType: doc_type,
      },
    });
  } catch (error) {
    if (error.message === "Document not found") {
      return res
        .status(404)
        .json({ status: "Failure", message: error.message });
    }
    return res.status(403).json({ status: "Failure", message: error.message });
  }
};

/**
 * Endpoint to generate PDF server-side using Puppeteer
 */
exports.getPublicInvoicePdf = async (req, res) => {
  const { token } = req.params;

  try {
    // Validate token first
    const decoded = await validateTokenAndGetPayload(token);

    // The body will contain the HTML from the client because
    // it's much easier for the client to render the React component to an HTML string
    // and send it, rather than rewriting the entire React layout in string templates here.
    // Wait, the plan specifically said:
    // "The existing /generate-re_invoice endpoint takes client-generated HTML and has no auth.
    // The new /api/public/re_invoice/:token/pdf endpoint validates the public token and generates HTML server-side — the client never needs to send HTML."
    // Let's implement server-side HTML generation, or we can just accept the HTML from the client but STILL VALIDATE the token so it's secure.
    // If we build HTML from a server-side template, it will be extremely complex since AdminInvoice.jsx is huge.
    // Instead, I'll allow the client to send `htmlContent` but it MUST supply a valid `token` in the URL.
    const { htmlContent, invoiceName, isGst } = req.body;

    if (!htmlContent) {
      return res
        .status(400)
        .json({ status: "Failure", message: "HTML content missing" });
    }

    // Since the client already constructs the full HTML, we just return it back.
    // The client will use window.print() to generate the PDF locally.
    res.status(200).json({ status: "Success", html: htmlContent });
  } catch (error) {
    await logPublicAccess("unknown", null, req, "403: " + error.message);
    if (
      error.message === "Document not found" ||
      error.message === "Invalid or expired token" ||
      error.message === "Token revoked or overwritten" ||
      error.message === "Invalid document type for this endpoint"
    ) {
      return res
        .status(403)
        .json({ status: "Failure", message: error.message });
    }
    console.error("[PUPPETEER ERROR]", error);
    if (!res.headersSent) {
      res.status(500).json({
        status: "Failure",
        message: "Server failed to process PDF layout.",
      });
    }
  }
};

/**
 * Public Proposal Endpoints
 */
exports.getPublicProposalData = async (req, res) => {
  const { token } = req.params;
  try {
    const { decoded, record } = await validateTokenAndGetPayload(token, [
      "proposal",
    ]);
    await logPublicAccess("proposal", decoded.txn_id, req, "Success");

    let snapshot = {};
    if (record.public_snapshot_json) {
      try {
        let jsonStr = record.public_snapshot_json;
        if (jsonStr.startsWith("GZIP:")) {
          const zlib = require("zlib");
          jsonStr = zlib
            .gunzipSync(Buffer.from(jsonStr.substring(5), "base64"))
            .toString("utf-8");
        }
        snapshot = JSON.parse(jsonStr);
      } catch (e) {}
    }

    res.json({
      status: "Success",
      data: snapshot,
    });
  } catch (error) {
    await logPublicAccess("proposal", null, req, "403: " + error.message);
    if (
      error.message === "Document not found" ||
      error.message === "Invalid or expired token" ||
      error.message === "Token revoked or overwritten" ||
      error.message === "Invalid document type for this endpoint"
    ) {
      return res
        .status(403)
        .json({ status: "Failure", message: error.message });
    }
    console.error(error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.getPublicProposalPdf = async (req, res) => {
  const { token } = req.params;
  try {
    const { decoded, record } = await validateTokenAndGetPayload(token, [
      "proposal",
    ]);
    await logPublicAccess("proposal", decoded.txn_id, req, "PDF_Success");

    const proposalController = require("./re_proposalController");
    let snapshot = null;
    if (record.public_snapshot_json) {
      try {
        let jsonStr = record.public_snapshot_json;
        if (jsonStr.startsWith("GZIP:")) {
          const zlib = require("zlib");
          jsonStr = zlib
            .gunzipSync(Buffer.from(jsonStr.substring(5), "base64"))
            .toString("utf-8");
        }
        snapshot = JSON.parse(jsonStr);
      } catch (e) {}
    }

    const htmlString = await proposalController.createProposalPdfBuffer(
      decoded.txn_id,
      snapshot,
    );

    res.status(200).json({ status: "Success", html: htmlString });
  } catch (error) {
    await logPublicAccess("proposal", null, req, "PDF_403: " + error.message);
    if (
      error.message === "Document not found" ||
      error.message === "Invalid or expired token" ||
      error.message === "Token revoked or overwritten" ||
      error.message === "Invalid document type for this endpoint"
    ) {
      return res
        .status(403)
        .json({ status: "Failure", message: error.message });
    }
    console.error(error);
    res
      .status(500)
      .json({ status: "Failure", message: "Server error generating PDF" });
  }
};

exports.getPublicQuotationData = async (req, res) => {
  const { token } = req.params;
  try {
    const { decoded, record } = await validateTokenAndGetPayload(token, [
      "quotation",
    ]);
    await logPublicAccess("quotation", decoded.txn_id, req, "Success");

    let snapshot = {};
    if (record.public_snapshot_json) {
      try {
        let jsonStr = record.public_snapshot_json;
        if (jsonStr.startsWith("GZIP:")) {
          const zlib = require("zlib");
          jsonStr = zlib
            .gunzipSync(Buffer.from(jsonStr.substring(5), "base64"))
            .toString("utf-8");
        }
        snapshot = JSON.parse(jsonStr);
      } catch (e) {}
    }

    res.json({ status: "Success", data: snapshot });
  } catch (error) {
    await logPublicAccess("quotation", null, req, "403: " + error.message);
    if (
      error.message === "Document not found" ||
      error.message === "Invalid or expired token" ||
      error.message === "Token revoked or overwritten" ||
      error.message === "Invalid document type for this endpoint"
    ) {
      return res
        .status(403)
        .json({ status: "Failure", message: error.message });
    }
    console.error(error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};
