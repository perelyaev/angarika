import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Checkbox,
  Progress,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from './index.js';

afterEach(cleanup);

describe('shadcn-style primitives', () => {
  it('переключает Tabs по клику', () => {
    render(
      <Tabs defaultValue="a">
        <TabsList>
          <TabsTrigger value="a">A</TabsTrigger>
          <TabsTrigger value="b">B</TabsTrigger>
        </TabsList>
        <TabsContent value="a">Panel A</TabsContent>
        <TabsContent value="b">Panel B</TabsContent>
      </Tabs>,
    );

    expect(screen.getByText('Panel A')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'B' }));
    expect(screen.getByText('Panel B')).toBeTruthy();
    expect(screen.queryByText('Panel A')).toBeNull();
  });

  it('Switch отдаёт onCheckedChange и aria-checked', () => {
    const onChange = vi.fn();
    render(<Switch aria-label="toggle" onCheckedChange={onChange} />);
    const button = screen.getByRole('switch');
    expect(button.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(button);
    expect(onChange).toHaveBeenCalledWith(true);
    expect(button.getAttribute('aria-checked')).toBe('true');
  });

  it('Checkbox отдаёт onCheckedChange', () => {
    const onChange = vi.fn();
    render(<Checkbox aria-label="agree" onCheckedChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('Progress выставляет aria-атрибуты', () => {
    render(<Progress value={30} max={60} aria-label="progress" />);
    const bar = screen.getByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('30');
    expect(bar.getAttribute('aria-valuemax')).toBe('60');
  });

  it('Table рендерит семантическую разметку', () => {
    render(
      <Table>
        <TableBody>
          <TableRow>
            <TableCell>cell</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    expect(screen.getByRole('table')).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'cell' })).toBeTruthy();
  });

  it('Tooltip связывает trigger и content', () => {
    render(
      <Tooltip>
        <TooltipTrigger>trigger</TooltipTrigger>
        <TooltipContent>hint</TooltipContent>
      </Tooltip>,
    );
    expect(screen.getByRole('tooltip').textContent).toBe('hint');
    expect(screen.getByText('trigger').getAttribute('aria-describedby')).toBe(
      screen.getByRole('tooltip').id,
    );
  });
});
