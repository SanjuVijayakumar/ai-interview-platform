import mongoose from "mongoose";

// The event ID is the archive's unique MongoDB _id. Provision the collection explicitly.
const accountStatusAuditSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  event: { type: mongoose.Schema.Types.Mixed, required: true, immutable: true },
  deliveryFence: { type: String, required: true },
}, {
  collection: "account_status_audit",
  autoCreate: false,
  autoIndex: false,
  versionKey: false,
});

export default mongoose.model("AccountStatusAudit", accountStatusAuditSchema);
