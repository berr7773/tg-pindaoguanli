import { Button } from 'antd';
import { DownOutlined, PlusOutlined } from '@ant-design/icons';
import type { Category } from '../types';

type Props = {
  primaryCategories: Category[];
  childrenOf: (parentId: string) => Category[];
  activeCategoryId?: string;
  expandedIds: string[];
  onToggle: (id: string) => void;
  onSelect: (id: string, options?: { expand?: boolean }) => void;
  onCreatePrimary: () => void;
};

export default function CategoryTreeNav({
  primaryCategories,
  childrenOf,
  activeCategoryId,
  expandedIds,
  onToggle,
  onSelect,
  onCreatePrimary,
}: Props) {
  return (
    <div className="category-nav">
      {primaryCategories.map((category) => {
        const children = childrenOf(category.id);
        const expanded = expandedIds.includes(category.id);
        const childActive = children.some((item) => item.id === activeCategoryId);
        const selected = activeCategoryId === category.id;
        return (
          <div key={category.id} className={`category-nav-group${expanded ? ' open' : ''}${selected || childActive ? ' selected' : ''}`}>
            <div className={`category-nav-row${selected ? ' active' : ''}${childActive ? ' in-path' : ''}`}>
              <button
                type="button"
                className={`category-nav-item level-1${selected ? ' active' : ''}${childActive ? ' in-path' : ''}`}
                onClick={() => onSelect(category.id, { expand: false })}
              >
                <span className="category-dot" style={{ background: category.color }} />
                <span className="category-nav-name">{category.name}</span>
              </button>
              {children.length > 0 && (
                <button
                  type="button"
                  className="category-nav-arrow-btn"
                  aria-expanded={expanded}
                  aria-label={expanded ? `收起${category.name}` : `展开${category.name}`}
                  onClick={() => onToggle(category.id)}
                >
                  <DownOutlined className={`category-nav-arrow${expanded ? ' open' : ''}`} />
                </button>
              )}
            </div>
            {expanded && children.length > 0 && (
              <div className="category-nav-children">
                {children.map((child) => (
                  <button
                    type="button"
                    key={child.id}
                    className={`category-nav-item level-2${activeCategoryId === child.id ? ' active' : ''}`}
                    onClick={() => onSelect(child.id)}
                  >
                    <span className="category-dot" style={{ background: child.color, width: 6, height: 6 }} />
                    <span className="category-nav-name">{child.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
      <Button type="text" icon={<PlusOutlined />} className="add-category-nav" onClick={onCreatePrimary}>新建一级分类</Button>
    </div>
  );
}
