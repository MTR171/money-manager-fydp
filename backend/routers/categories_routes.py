from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from typing import List
from database import get_db
from auth import get_current_user
from ml.adaptive_budget import EXPENSE_INLINE_CHIPS, EXPENSE_MORE_CHIPS, INCOME_CHIPS
from models import CustomCategory, User
from schemas import CustomCategoryCreate, CustomCategoryOut

router = APIRouter(prefix="/api/categories", tags=["Categories"])

DEFAULT_CATEGORIES = [
    {"name": "Food/Dining",   "icon": "🍔", "color": "#f59e0b", "type": "expense", "is_custom": False},
    {"name": "Tea/Snacks",    "icon": "☕", "color": "#eab308", "type": "expense", "is_custom": False},
    {"name": "Housing/Rent",  "icon": "🏠", "color": "#06b6d4", "type": "expense", "is_custom": False},
    {"name": "Transport",     "icon": "🚗", "color": "#10b981", "type": "expense", "is_custom": False},
    {"name": "Entertainment", "icon": "🎮", "color": "#8b5cf6", "type": "expense", "is_custom": False},
    {"name": "Utilities",     "icon": "⚡", "color": "#3b82f6", "type": "expense", "is_custom": False},
    {"name": "Healthcare",    "icon": "💊", "color": "#f43f5e", "type": "expense", "is_custom": False},
    {"name": "Shopping",      "icon": "🛍", "color": "#f97316", "type": "expense", "is_custom": False},
    {"name": "Education",     "icon": "🎓", "color": "#14b8a6", "type": "expense", "is_custom": False},
    {"name": "Other",         "icon": "📦", "color": "#84cc16", "type": "both",    "is_custom": False},
]


@router.get("")
def list_categories(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Return built-in categories merged with the user's custom categories."""
    customs = db.query(CustomCategory).filter(CustomCategory.user_id == current_user.id).order_by(CustomCategory.created_at.asc()).all()
    custom_items = [
        {
            "id": c.id,
            "name": c.name,
            "icon": c.icon,
            "color": c.color,
            "type": c.type,
            "is_custom": True,
        }
        for c in customs
    ]
    return {
        "categories": DEFAULT_CATEGORIES + custom_items,
        "custom_categories": custom_items,
        "student_sectors": {
            "expense_inline": EXPENSE_INLINE_CHIPS,
            "expense_more": EXPENSE_MORE_CHIPS,
            "income_chips": INCOME_CHIPS,
        },
    }


@router.post("", response_model=CustomCategoryOut, status_code=201)
def create_custom_category(
    payload: CustomCategoryCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    clean_name = payload.name.strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Category name cannot be empty")
    if any(d["name"].lower() == clean_name.lower() for d in DEFAULT_CATEGORIES):
        raise HTTPException(status_code=400, detail="Default category already exists")
    existing = db.query(CustomCategory).filter(
        CustomCategory.user_id == current_user.id,
        CustomCategory.name.ilike(clean_name)
    ).first()
    if existing:
        raise HTTPException(status_code=400, detail="Custom category already exists")

    cat = CustomCategory(
        user_id=current_user.id,
        name=clean_name,
        type=payload.type,
        icon=payload.icon or "📌",
        color=payload.color or "#10b981",
    )
    db.add(cat)
    db.commit()
    db.refresh(cat)
    return cat


@router.delete("/{category_id}", status_code=204)
def delete_custom_category(
    category_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    cat = db.query(CustomCategory).filter(
        CustomCategory.id == category_id,
        CustomCategory.user_id == current_user.id
    ).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Custom category not found")
    db.delete(cat)
    db.commit()
