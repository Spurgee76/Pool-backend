const express = require("express");
const axios = require("axios");
const cors = require("cors");
require("dotenv").config();

const app = express();

app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 5000;

const payments = [];

const PRICE_PER_GAME = 20;

function getMpesaBaseUrl() {
  return process.env.MPESA_ENV === "production"
    ? "https://api.safaricom.co.ke"
    : "https://sandbox.safaricom.co.ke";
}

function generateTimestamp() {
  const now = new Date();

  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const date = String(now.getDate()).padStart(2, "0");
  const hour = String(now.getHours()).padStart(2, "0");
  const minute = String(now.getMinutes()).padStart(2, "0");
  const second = String(now.getSeconds()).padStart(2, "0");

  return `${year}${month}${date}${hour}${minute}${second}`;
}

function formatPhoneNumber(phone) {
  let cleaned = phone.toString().trim();

  if (cleaned.startsWith("0")) {
    cleaned = "254" + cleaned.substring(1);
  }

  if (cleaned.startsWith("+")) {
    cleaned = cleaned.substring(1);
  }

  return cleaned;
}

async function getAccessToken() {
  const auth = Buffer.from(
    `${process.env.MPESA_CONSUMER_KEY}:${process.env.MPESA_CONSUMER_SECRET}`
  ).toString("base64");

  const response = await axios.get(
    `${getMpesaBaseUrl()}/oauth/v1/generate?grant_type=client_credentials`,
    {
      headers: {
        Authorization: `Basic ${auth}`
      }
    }
  );

  return response.data.access_token;
}

app.get("/", (req, res) => {
  res.json({
    message: "Pool games M-Pesa backend is running"
  });
});

app.post("/api/mpesa/stkpush", async (req, res) => {
  try {
    const { phone, games } = req.body;

    if (!phone || !games) {
      return res.status(400).json({
        success: false,
        message: "Phone number and number of games are required"
      });
    }

    const numberOfGames = Number(games);

    if (numberOfGames <= 0) {
      return res.status(400).json({
        success: false,
        message: "Number of games must be at least 1"
      });
    }

    const amount = numberOfGames * PRICE_PER_GAME;
    const formattedPhone = formatPhoneNumber(phone);
    const timestamp = generateTimestamp();

    const password = Buffer.from(
      `${process.env.MPESA_SHORTCODE}${process.env.MPESA_PASSKEY}${timestamp}`
    ).toString("base64");

    const accessToken = await getAccessToken();

    const stkResponse = await axios.post(
      `${getMpesaBaseUrl()}/mpesa/stkpush/v1/processrequest`,
      {
        BusinessShortCode: process.env.MPESA_SHORTCODE,
        Password: password,
        Timestamp: timestamp,
        TransactionType: "CustomerPayBillOnline",
        Amount: amount,
        PartyA: formattedPhone,
        PartyB: process.env.MPESA_SHORTCODE,
        PhoneNumber: formattedPhone,
        CallBackURL: process.env.CALLBACK_URL,
        AccountReference: `POOL-${numberOfGames}-GAMES`,
        TransactionDesc: `Payment for ${numberOfGames} pool game(s)`
      },
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json"
        }
      }
    );

    const payment = {
      id: Date.now(),
      phone: formattedPhone,
      games: numberOfGames,
      amount,
      status: "pending",
      checkoutRequestId: stkResponse.data.CheckoutRequestID,
      merchantRequestId: stkResponse.data.MerchantRequestID,
      mpesaReceiptNumber: null,
      createdAt: new Date().toISOString()
    };

    payments.push(payment);

    res.json({
      success: true,
      message: "M-Pesa prompt sent. Customer should enter PIN.",
      data: {
        checkoutRequestId: payment.checkoutRequestId,
        games: payment.games,
        amount: payment.amount
      }
    });
  } catch (error) {
    console.error("STK Push Error:", error.response?.data || error.message);

    res.status(500).json({
      success: false,
      message: "Failed to send M-Pesa prompt",
      error: error.response?.data || error.message
    });
  }
});

app.post("/api/mpesa/callback", (req, res) => {
  console.log("M-Pesa callback:", JSON.stringify(req.body, null, 2));

  const callback = req.body.Body?.stkCallback;

  if (!callback) {
    return res.json({
      success: false,
      message: "Invalid callback format"
    });
  }

  const checkoutRequestId = callback.CheckoutRequestID;
  const resultCode = callback.ResultCode;
  const resultDesc = callback.ResultDesc;

  const payment = payments.find(
    (p) => p.checkoutRequestId === checkoutRequestId
  );

  if (!payment) {
    return res.json({
      success: false,
      message: "Payment not found"
    });
  }

  if (resultCode === 0) {
    const callbackItems = callback.CallbackMetadata?.Item || [];

    const receiptItem = callbackItems.find(
      (item) => item.Name === "MpesaReceiptNumber"
    );

    payment.status = "paid";
    payment.mpesaReceiptNumber = receiptItem?.Value || null;
    payment.paidAt = new Date().toISOString();
  } else {
    payment.status = "failed";
    payment.failureReason = resultDesc;
  }

  res.json({
  ResultCode: 0,
  ResultDesc: "Callback processed successfully"
});
});

app.get("/api/payment-status/:checkoutRequestId", (req, res) => {
  const payment = payments.find(
    (p) => p.checkoutRequestId === req.params.checkoutRequestId
  );

  if (!payment) {
    return res.status(404).json({
      success: false,
      message: "Payment not found"
    });
  }

  res.json({
    success: true,
    payment
  });
});

app.get("/api/payments", (req, res) => {
  res.json(payments.slice().reverse());
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});