from datetime import datetime
from sqlalchemy import Column, Integer, String, Float, Boolean, DateTime, ForeignKey, Enum
from sqlalchemy.orm import relationship
from database import Base

class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    email = Column(String, unique=True, index=True)
    phone = Column(String(20), unique=True, index=True, nullable=True)
    hashed_password = Column(String)
    full_name = Column(String)
    monthly_income = Column(Float, default=0.0)
    target_savings_goal = Column(Float, default=0.0)
    currency = Column(String, default="USD")
    created_at = Column(DateTime, default=datetime.utcnow)
    is_active = Column(Boolean, default=True)
    is_verified = Column(Boolean, default=False)
    is_admin = Column(Boolean, default=False, nullable=False)
    is_suspended = Column(Boolean, default=False, nullable=True)
    role = Column(String(32), default='user', nullable=True)
    verification_token = Column(String, nullable=True, index=True)
    otp_code = Column(String, nullable=True)
    otp_expiry = Column(DateTime, nullable=True)
    sms_webhook_token = Column(String, nullable=True, index=True)
    monthly_base_income_hint = Column(Float, nullable=True)

    transactions = relationship("Transaction", back_populates="user")
    budgets = relationship("Budget", back_populates="user")
    goals = relationship('Goal', back_populates='user')
    category_budgets = relationship('CategoryBudget', back_populates='user')
    bills = relationship('Bill', back_populates='user')
    wallets = relationship('Wallet', back_populates='user')
    loans = relationship('LoanEntry', back_populates='user')
    custom_categories = relationship('CustomCategory', back_populates='user')

class Transaction(Base):
    __tablename__ = "transactions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), index=True)
    wallet_id = Column(Integer, ForeignKey("wallets.id"), nullable=True, index=True)
    amount = Column(Float)
    type = Column(String) # 'income' | 'expense'
    category = Column(String)
    date = Column(DateTime, index=True)
    note = Column(String, nullable=True)
    flow_class = Column(String, nullable=True, index=True)  # base_recurring | irregular_one_off | earmarked_pass_through | debt_or_transfer
    budget_bucket = Column(String, nullable=True)  # needs | wants | savings | pass_through | debt_transfer | income_base | income_irregular
    review_status = Column(String, nullable=True, index=True)  # ok | needs_review
    created_at = Column(DateTime, default=datetime.utcnow)

    user = relationship("User", back_populates="transactions")
    wallet = relationship("Wallet", back_populates="transactions")

    @property
    def description(self):
        return self.note

    @description.setter
    def description(self, value):
        self.note = value

class Budget(Base):
    __tablename__ = "budgets"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), unique=True)
    monthly_limit = Column(Float)
    food_pct = Column(Float, default=15.0)
    housing_pct = Column(Float, default=30.0)
    transport_pct = Column(Float, default=10.0)
    entertainment_pct = Column(Float, default=5.0)
    utilities_pct = Column(Float, default=10.0)
    healthcare_pct = Column(Float, default=5.0)
    shopping_pct = Column(Float, default=10.0)
    other_pct = Column(Float, default=15.0)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    user = relationship("User", back_populates="budgets")

class Goal(Base):
    __tablename__ = 'goals'
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey('users.id'), index=True)
    title = Column(String)  # e.g. 'Emergency Fund', 'Laptop'
    target_amount = Column(Float)
    current_amount = Column(Float, default=0.0)
    deadline = Column(DateTime, nullable=True)
    icon = Column(String, default='🎯')  # emoji icon for display
    created_at = Column(DateTime, default=datetime.utcnow)
    user = relationship('User', back_populates='goals')

class CategoryBudget(Base):
    __tablename__ = 'category_budgets'
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey('users.id'), index=True)
    category = Column(String)  # canonical or user custom category
    monthly_limit = Column(Float)
    month = Column(Integer)  # 1-12
    year = Column(Integer)
    rollover_enabled = Column(Boolean, default=False)
    rollover_amount = Column(Float, default=0.0)
    created_at = Column(DateTime, default=datetime.utcnow)
    user = relationship('User', back_populates='category_budgets')

class Bill(Base):
    __tablename__ = 'bills'
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey('users.id'), index=True)
    title = Column(String)  # e.g. 'Internet', 'House Rent'
    amount = Column(Float)
    due_date = Column(DateTime)
    is_paid = Column(Boolean, default=False)
    recurring_frequency = Column(String, default='monthly')  # 'monthly','weekly','yearly','one-time'
    category = Column(String, default='Utilities')
    created_at = Column(DateTime, default=datetime.utcnow)
    user = relationship('User', back_populates='bills')

class Wallet(Base):
    __tablename__ = 'wallets'
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey('users.id'), index=True)
    name = Column(String)           # e.g. 'My bKash', 'Cash Wallet', 'Rocket'
    type = Column(String, default='cash')  # cash | bkash | nagad | rocket | bank | other
    balance = Column(Float, default=0.0)
    color = Column(String, default='#10b981')   # hex color
    icon = Column(String, default='💵')          # emoji icon
    created_at = Column(DateTime, default=datetime.utcnow)
    user = relationship('User', back_populates='wallets')
    transactions = relationship('Transaction', back_populates='wallet')
    transfers_from = relationship('WalletTransfer', foreign_keys='WalletTransfer.from_wallet_id', back_populates='from_wallet')
    transfers_to   = relationship('WalletTransfer', foreign_keys='WalletTransfer.to_wallet_id',   back_populates='to_wallet')

class CustomCategory(Base):
    __tablename__ = 'custom_categories'
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey('users.id'), index=True)
    name = Column(String)
    type = Column(String, default='expense')  # 'expense' | 'income' | 'both'
    icon = Column(String, default='📌')
    color = Column(String, default='#10b981')
    created_at = Column(DateTime, default=datetime.utcnow)
    user = relationship('User', back_populates='custom_categories')

class WalletTransfer(Base):
    __tablename__ = 'wallet_transfers'
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey('users.id'), index=True)
    from_wallet_id = Column(Integer, ForeignKey('wallets.id'))
    to_wallet_id   = Column(Integer, ForeignKey('wallets.id'))
    amount = Column(Float)
    date = Column(DateTime, default=datetime.utcnow)
    note = Column(String, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    from_wallet = relationship('Wallet', foreign_keys=[from_wallet_id], back_populates='transfers_from')
    to_wallet   = relationship('Wallet', foreign_keys=[to_wallet_id],   back_populates='transfers_to')

class LoanEntry(Base):
    __tablename__ = 'loan_entries'
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey('users.id'), index=True)
    person_name = Column(String)
    amount = Column(Float)
    type = Column(String)   # 'lent' | 'borrowed'
    date = Column(DateTime, default=datetime.utcnow)
    note = Column(String, nullable=True)
    is_settled = Column(Boolean, default=False)
    settled_date = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    user = relationship('User', back_populates='loans')


class SystemMeta(Base):
    __tablename__ = 'system_meta'
    key = Column(String, primary_key=True, index=True)
    value = Column(String, nullable=False)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class BatchIdempotencyKey(Base):
    """Additive idempotency ledger preventing duplicate batch saves on slow mobile networks."""
    __tablename__ = 'batch_idempotency_keys'
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey('users.id'), index=True, nullable=False)
    idempotency_key = Column(String, unique=True, index=True, nullable=False)
    result_json = Column(String, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow, index=True)


class ExpectedPeriodicEvent(Base):
    """User-configured recurring earmarked event (e.g., Semester Fee months) for early warnings."""
    __tablename__ = 'expected_periodic_events'
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey('users.id'), index=True, nullable=False)
    title = Column(String, nullable=False)
    keyword = Column(String, nullable=True)
    category = Column(String, nullable=True, default='Semester/Exam Fees')
    expected_amount_min = Column(Float, nullable=False, default=0.0)
    expected_amount_max = Column(Float, nullable=False, default=0.0)
    due_months = Column(String, nullable=False)  # CSV e.g. "1,5,9"
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class AdaptiveBudgetDismissal(Base):
    """Records when a user explicitly dismisses a target month's adaptive budget draft card."""
    __tablename__ = 'adaptive_budget_dismissals'
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey('users.id'), index=True, nullable=False)
    month = Column(Integer, nullable=False)
    year = Column(Integer, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)


class AdminInvite(Base):
    """One-time, 24h SHA-256-hashed invite tokens for granting Admin access."""
    __tablename__ = 'admin_invites'
    id = Column(Integer, primary_key=True, index=True)
    email = Column(String, nullable=False, index=True)
    token_hash = Column(String, unique=True, index=True, nullable=False)
    invited_by = Column(String, nullable=False)
    status = Column(String, default='pending', nullable=False)  # pending | accepted | revoked | expired
    expires_at = Column(DateTime, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)


class OtpCode(Base):
    """SHA-256-hashed 6-digit email OTP codes for signup verification & password reset."""
    __tablename__ = 'otp_codes'
    id = Column(Integer, primary_key=True, index=True)
    email = Column(String, nullable=False, index=True)
    purpose = Column(String(32), nullable=False, index=True)  # signup | reset_password
    code_hash = Column(String(64), nullable=False)
    attempts = Column(Integer, default=0, nullable=False)
    expires_at = Column(DateTime, nullable=False)
    used = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)


class Announcement(Base):
    """Global dashboard announcement banner managed by Admin / Super Admin."""
    __tablename__ = 'announcements'
    id = Column(Integer, primary_key=True, index=True)
    message = Column(String, nullable=False)
    level = Column(String(20), default='info', nullable=False)  # info | warning
    is_active = Column(Boolean, default=True, nullable=False)
    created_by_email = Column(String, nullable=False)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False)


class UserFlag(Base):
    """Regular Admin report queue for Super Admin review (metadata only)."""
    __tablename__ = 'user_flags'
    id = Column(Integer, primary_key=True, index=True)
    target_user_id = Column(Integer, ForeignKey('users.id'), index=True, nullable=False)
    reported_by_email = Column(String, nullable=False)
    reason = Column(String, nullable=False)
    status = Column(String(20), default='open', nullable=False)  # open | resolved | dismissed
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)
    resolved_at = Column(DateTime, nullable=True)


class AdminAuditLog(Base):
    """Chronological immutable audit log of sensitive Admin / Super Admin actions."""
    __tablename__ = 'admin_audit_logs'
    id = Column(Integer, primary_key=True, index=True)
    actor_email = Column(String, nullable=False, index=True)
    actor_role = Column(String(32), nullable=False)
    action = Column(String(64), nullable=False, index=True)
    target = Column(String, nullable=True)
    details = Column(String, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow, index=True, nullable=False)
