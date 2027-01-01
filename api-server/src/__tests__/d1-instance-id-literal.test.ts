import { d1InstanceIdLiteralPredicate, isDigitsOnlyInstanceId } from '../services/archive.service';

describe('D1 instance id literal predicate', () => {
  it('inlines a validated digits-only id', () => {
    expect(d1InstanceIdLiteralPredicate('4443659332')).toBe('instance_id = 4443659332');
    expect(d1InstanceIdLiteralPredicate('1')).toBe('instance_id = 1');
  });

  it('rejects anything that is not digits only', () => {
    for (const bad of ['', ' ', '4443659332 ', ' 4443659332', '4443659332; DROP TABLE x', "1 OR 1=1", '12a', '-5', '1.5', '1e3', '٤٤', '12345678901234567890']) {
      expect(isDigitsOnlyInstanceId(bad)).toBe(false);
      expect(d1InstanceIdLiteralPredicate(bad)).toBeNull();
    }
  });
});
