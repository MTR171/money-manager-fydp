from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session
from typing import Any, List
from datetime import datetime
from database import get_db
from schemas import GoalCreate, GoalDeposit, GoalUpdate, GoalOut
from auth import get_current_user
from models import User, Goal, Transaction

router = APIRouter(prefix='/api/goals', tags=['Goals'])


@router.get('/', response_model=List[GoalOut])
def list_goals(current_user: User = Depends(get_current_user), db: Any = Depends(get_db)):
    return db.query(Goal).filter(Goal.user_id == current_user.id).order_by(Goal.created_at.desc()).all()


@router.post('/', response_model=GoalOut, status_code=201)
def create_goal(goal_in: GoalCreate, current_user: User = Depends(get_current_user), db: Any = Depends(get_db)):
    data = goal_in.model_dump()
    if data.get("deadline") is not None:
        data["deadline"] = data["deadline"].replace(tzinfo=None)
    goal = Goal(user_id=current_user.id, **data)
    db.add(goal)
    db.commit()
    db.refresh(goal)
    return goal


@router.patch('/{goal_id}/deposit', response_model=GoalOut)
@router.post('/{goal_id}/deposit', response_model=GoalOut)
def deposit_to_goal(goal_id: int, deposit: GoalDeposit, current_user: User = Depends(get_current_user), db: Any = Depends(get_db)):
    """Contribute/deposit funds to a goal and automatically deduct from Net Balance via expense transaction."""
    goal = db.query(Goal).filter(Goal.id == goal_id, Goal.user_id == current_user.id).first()
    if not goal:
        raise HTTPException(status_code=404, detail='Goal not found')
    
    goal.current_amount = min(goal.current_amount + deposit.amount, goal.target_amount)
    
    # Auto-create expense transaction to deduct from Net Balance
    trans = Transaction(
        user_id=current_user.id,
        amount=deposit.amount,
        type="expense",
        category="Savings/Goal Contribution",
        date=datetime.utcnow(),
        note=f"Goal Contribution: {goal.title}"
    )
    db.add(trans)
    
    db.commit()
    db.refresh(goal)
    return goal


@router.delete('/{goal_id}', status_code=204)
def delete_goal(goal_id: int, current_user: User = Depends(get_current_user), db: Any = Depends(get_db)):
    goal = db.query(Goal).filter(Goal.id == goal_id, Goal.user_id == current_user.id).first()
    if not goal:
        raise HTTPException(status_code=404, detail='Goal not found')
    db.delete(goal)
    db.commit()


@router.put('/{goal_id}', response_model=GoalOut)
@router.patch('/{goal_id}', response_model=GoalOut)
def update_goal(goal_id: int, goal_in: GoalUpdate, current_user: User = Depends(get_current_user), db: Any = Depends(get_db)):
    """Update goal title, target amount, deadline, or icon."""
    goal = db.query(Goal).filter(Goal.id == goal_id, Goal.user_id == current_user.id).first()
    if not goal:
        raise HTTPException(status_code=404, detail='Goal not found')
    update_data = goal_in.model_dump(exclude_unset=True)
    if update_data.get("deadline") is not None:
        update_data["deadline"] = update_data["deadline"].replace(tzinfo=None)
    for field, value in update_data.items():
        setattr(goal, field, value)
    db.commit()
    db.refresh(goal)
    return goal
