from pydantic import BaseModel, EmailStr, ConfigDict, Field, field_validator, model_validator
from typing import Optional, Literal, List, Dict, Any
from datetime import datetime
import re


_BANGLA_TO_EN_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")


def normalize_bd_phone(raw: str) -> str:
    """
    Normalize and strictly validate a Bangladeshi mobile number.
    Accepts 01XXXXXXXXX, +8801XXXXXXXXX, 8801XXXXXXXXX (including Bangla digits & spaces/dashes).
    Returns normalized 11-digit string matching ^01[3-9]\\d{8}$.
    """
    cleaned = (raw or "").translate(_BANGLA_TO_EN_DIGITS).strip()
    cleaned = re.sub(r"[\s\-().]+", "", cleaned)
    if cleaned.startswith("+880"):
        cleaned = "0" + cleaned[4:]
    elif cleaned.startswith("880") and len(cleaned) == 13:
        cleaned = "0" + cleaned[3:]
    if not re.match(r"^01[3-9]\d{8}$", cleaned):
        raise ValueError("Enter a valid Bangladeshi phone number (e.g. 017XXXXXXXX).")
    return cleaned


def validate_password_strength(password: str) -> str:
    """
    Enforce strong password rule:
    - Minimum 8 characters
    - At least 1 uppercase letter
    - At least 1 lowercase letter
    - At least 1 number
    - At least 1 special character (@$!%*?&#)
    """
    if len(password) < 8:
        raise ValueError("Password must be at least 8 characters long.")
    if not re.search(r"[A-Z]", password):
        raise ValueError("Password must contain at least 1 uppercase letter.")
    if not re.search(r"[a-z]", password):
        raise ValueError("Password must contain at least 1 lowercase letter.")
    if not re.search(r"[0-9]", password):
        raise ValueError("Password must contain at least 1 number.")
    if not re.search(r"[@$!%*?&#]", password):
        raise ValueError("Password must contain at least 1 special character (@$!%*?&#).")
    return password


# Auth/User schemas:
class UserCreate(BaseModel):
    email: EmailStr
    phone: str
    password: str
    full_name: Optional[str] = None
    name: Optional[str] = None

    @field_validator('phone')
    @classmethod
    def validate_phone(cls, v: str) -> str:
        return normalize_bd_phone(v)

    @field_validator('password')
    @classmethod
    def validate_password(cls, v: str) -> str:
        return validate_password_strength(v)

    @model_validator(mode='after')
    def ensure_name(self):
        resolved = (self.full_name or self.name or "").strip()
        if not resolved:
            raise ValueError("Full name is required.")
        self.full_name = resolved
        return self


class UserLogin(BaseModel):
    identifier: Optional[str] = None
    email: Optional[str] = None
    password: str

    @model_validator(mode='after')
    def ensure_identifier(self):
        resolved = (self.identifier or self.email or "").strip()
        if not resolved:
            raise ValueError("Email or phone number is required.")
        self.identifier = resolved
        return self


class VerifyOtpRequest(BaseModel):
    email: EmailStr
    otp: str

    @field_validator('otp')
    @classmethod
    def validate_otp(cls, v: str) -> str:
        cleaned = (v or "").translate(_BANGLA_TO_EN_DIGITS).strip()
        if not re.match(r"^\d{6}$", cleaned):
            raise ValueError("OTP must be a 6-digit numeric code.")
        return cleaned


class ResendOtpRequest(BaseModel):
    email: EmailStr
    purpose: Literal['signup', 'reset_password'] = 'signup'


class ForgotPasswordRequest(BaseModel):
    identifier: Optional[str] = None
    email: Optional[str] = None

    @model_validator(mode='after')
    def ensure_identifier(self):
        resolved = (self.identifier or self.email or "").strip()
        if not resolved:
            raise ValueError("Email or phone number is required.")
        self.identifier = resolved
        return self


class ResetPasswordRequest(BaseModel):
    email: EmailStr
    otp: str
    new_password: str

    @field_validator('otp')
    @classmethod
    def validate_otp(cls, v: str) -> str:
        cleaned = (v or "").translate(_BANGLA_TO_EN_DIGITS).strip()
        if not re.match(r"^\d{6}$", cleaned):
            raise ValueError("OTP must be a 6-digit numeric code.")
        return cleaned

    @field_validator('new_password')
    @classmethod
    def validate_new_password(cls, v: str) -> str:
        return validate_password_strength(v)


class PasswordResetRequest(BaseModel):
    email: EmailStr
    new_password: str

    @field_validator('new_password')
    @classmethod
    def validate_new_password(cls, v: str) -> str:
        return validate_password_strength(v)


class UserUpdate(BaseModel):
    full_name: Optional[str] = None
    monthly_income: Optional[float] = None
    monthly_base_income_hint: Optional[float] = None
    target_savings_goal: Optional[float] = None
    currency: Optional[str] = None


class UserOut(BaseModel):
    id: int
    email: EmailStr
    phone: Optional[str] = None
    full_name: str
    monthly_income: float
    monthly_base_income_hint: Optional[float] = None
    target_savings_goal: float
    currency: str
    is_verified: bool = False
    is_admin: bool = False
    is_super_admin: bool = False
    is_suspended: bool = False
    role: str = "user"
    created_at: datetime
    
    model_config = ConfigDict(from_attributes=True)


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = 'bearer'
    user: UserOut


class RegisterResponse(BaseModel):
    message: str
    email: str
    requires_verification: bool = True
    is_verified: bool = False
    email_sent: bool = False
    email_error: Optional[str] = None
    verification_link: Optional[str] = None
    access_token: Optional[str] = None
    user: Optional[UserOut] = None


class VerifyEmailResponse(BaseModel):
    status: str
    message: str

# Transaction schemas:
class TransactionCreate(BaseModel):
    amount: float = Field(gt=0)
    type: Literal['income', 'expense']
    category: Optional[str] = None
    date: datetime
    note: Optional[str] = None
    description: Optional[str] = None
    wallet_id: Optional[int] = None
    flow_class: Optional[str] = None
    budget_bucket: Optional[str] = None
    review_status: Optional[str] = None

class TransactionUpdate(BaseModel):
    amount: Optional[float] = None
    type: Optional[Literal['income', 'expense']] = None
    category: Optional[str] = None
    date: Optional[datetime] = None
    note: Optional[str] = None
    description: Optional[str] = None
    wallet_id: Optional[int] = None
    flow_class: Optional[str] = None
    budget_bucket: Optional[str] = None
    review_status: Optional[str] = None

class TransactionClassifyRequest(BaseModel):
    flow_class: Optional[Literal['base_recurring', 'irregular_one_off', 'earmarked_pass_through', 'debt_or_transfer']] = None
    budget_bucket: Optional[str] = None
    category: Optional[str] = None
    review_status: Optional[Literal['ok', 'needs_review']] = None

class TransactionOut(BaseModel):
    id: int
    user_id: int
    wallet_id: Optional[int] = None
    amount: float
    type: str
    category: str
    date: datetime
    note: Optional[str] = None
    description: Optional[str] = None
    flow_class: Optional[str] = None
    budget_bucket: Optional[str] = None
    review_status: Optional[str] = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)

class TransactionCreateResponse(TransactionOut):
    large_inflow_prompt: bool = False
    large_inflow_threshold: Optional[float] = None

# Budget schemas:
class BudgetCreate(BaseModel):
    monthly_limit: float
    food_pct: Optional[float] = 15.0
    housing_pct: Optional[float] = 30.0
    transport_pct: Optional[float] = 10.0
    entertainment_pct: Optional[float] = 5.0
    utilities_pct: Optional[float] = 10.0
    healthcare_pct: Optional[float] = 5.0
    shopping_pct: Optional[float] = 10.0
    other_pct: Optional[float] = 15.0

class BudgetOut(BaseModel):
    id: int
    user_id: int
    monthly_limit: float
    food_pct: float
    housing_pct: float
    transport_pct: float
    entertainment_pct: float
    utilities_pct: float
    healthcare_pct: float
    shopping_pct: float
    other_pct: float
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)

# Analytics schemas:
class SummaryResponse(BaseModel):
    total_income: float
    total_expense: float
    net_balance: float
    savings_rate: float
    period: str

class CategoryBreakdown(BaseModel):
    category: str
    amount: float
    percentage: float

class RecommendationAlert(BaseModel):
    type: str
    title: str
    message: str

class RuleBasedAnalysis(BaseModel):
    budget_metrics: Dict[str, Any]
    alerts: List[RecommendationAlert]
    recommendations: List[str]

class MLPredictRequest(BaseModel):
    daily_avg_spend: float
    spending_velocity: float
    savings_ratio: float
    days_left: int
    top_category_ratio: float

class MLPredictResponse(BaseModel):
    risk_level: Literal['Low', 'Medium', 'High']
    confidence_score: float
    key_drivers: List[str]

# Budget Benchmark (50/30/20 advisor) schema
class BudgetBenchmarkCategory(BaseModel):
    category: str
    spent: float
    benchmark_limit: float
    percentage_of_benchmark: float
    status: Literal['safe', 'warning', 'over']

class BudgetBenchmark(BaseModel):
    income_ref: float
    needs_spent: float
    needs_target: float
    needs_pct: float
    wants_spent: float
    wants_target: float
    wants_pct: float
    actual_savings: float
    savings_target: float
    savings_pct: float
    projected_monthly_spend: float
    category_breakdown: List[BudgetBenchmarkCategory]
    summary: str  # e.g. "On track", "Needs attention"

# Goal schemas
class GoalCreate(BaseModel):
    title: str
    target_amount: float = Field(gt=0)
    current_amount: float = Field(default=0.0, ge=0)
    deadline: Optional[datetime] = None
    icon: str = '🎯'

class GoalDeposit(BaseModel):
    amount: float = Field(gt=0)

class GoalUpdate(BaseModel):
    title: Optional[str] = None
    target_amount: Optional[float] = Field(default=None, gt=0)
    deadline: Optional[datetime] = None
    icon: Optional[str] = None

class GoalOut(BaseModel):
    id: int
    user_id: int
    title: str
    target_amount: float
    current_amount: float
    deadline: Optional[datetime]
    icon: str
    created_at: datetime
    model_config = ConfigDict(from_attributes=True)

# CategoryBudget schemas
class CategoryBudgetCreate(BaseModel):
    category: str
    monthly_limit: float = Field(gt=0)
    month: int = Field(ge=1, le=12)
    year: int
    rollover_enabled: bool = False

class CategoryBudgetOut(BaseModel):
    id: int
    user_id: int
    category: str
    monthly_limit: float
    month: int
    year: int
    rollover_enabled: bool = False
    rollover_amount: float = 0.0
    created_at: datetime
    model_config = ConfigDict(from_attributes=True)

class BudgetStatusItem(BaseModel):
    category: str
    monthly_limit: float
    rollover_enabled: bool = False
    rollover_amount: float = 0.0
    effective_limit: float = 0.0
    spent: float
    remaining: float
    percentage: float
    status: Literal['safe', 'warning', 'over']

# CustomCategory schemas
class CustomCategoryCreate(BaseModel):
    name: str
    type: Literal['expense', 'income', 'both'] = 'expense'
    icon: str = '📌'
    color: str = '#10b981'

class CustomCategoryOut(BaseModel):
    id: int
    user_id: int
    name: str
    type: str
    icon: str
    color: str
    created_at: datetime
    model_config = ConfigDict(from_attributes=True)

# Bill schemas
class BillCreate(BaseModel):
    title: str
    amount: float = Field(gt=0)
    due_date: datetime
    recurring_frequency: str = 'monthly'
    category: str = 'Utilities'
    is_paid: bool = False

class BillUpdate(BaseModel):
    title: Optional[str] = None
    amount: Optional[float] = None
    due_date: Optional[datetime] = None
    recurring_frequency: Optional[str] = None
    category: Optional[str] = None
    is_paid: Optional[bool] = None

class BillOut(BaseModel):
    id: int
    user_id: int
    title: str
    amount: float
    due_date: datetime
    is_paid: bool
    recurring_frequency: str
    category: str
    created_at: datetime
    model_config = ConfigDict(from_attributes=True)

# Cashflow trend schema
class CashflowMonth(BaseModel):
    month: str
    income: float
    expense: float

# Adaptive Budget v2.0 schemas
class ExpectedPeriodicEventCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)
    keyword: Optional[str] = None
    category: Optional[str] = 'Semester/Exam Fees'
    expected_amount_min: float = Field(ge=0)
    expected_amount_max: float = Field(ge=0)
    due_months: str = Field(..., min_length=1, max_length=60)  # e.g. "1,5,9"

class ExpectedPeriodicEventOut(BaseModel):
    id: int
    user_id: int
    title: str
    keyword: Optional[str] = None
    category: Optional[str] = None
    expected_amount_min: float
    expected_amount_max: float
    due_months: str
    is_active: bool = True
    created_at: datetime
    model_config = ConfigDict(from_attributes=True)

class AdaptiveBudgetApplyRequest(BaseModel):
    month: int = Field(ge=1, le=12)
    year: int = Field(ge=2020, le=2100)
    overwrite_existing: bool = False
    selected_categories: Optional[List[str]] = None

class AdaptiveBudgetDismissRequest(BaseModel):
    month: int = Field(ge=1, le=12)
    year: int = Field(ge=2020, le=2100)
