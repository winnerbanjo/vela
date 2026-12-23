import React from 'react';

interface VelaLogoProps {
  className?: string;
  variant?: 'dark' | 'light' | 'lime';
  size?: 'sm' | 'md' | 'lg';
}

export const VelaLogo: React.FC<VelaLogoProps> = ({
  className = '',
  variant = 'dark',
  size = 'md',
}) => {
  const sizeStyles = {
    sm: 'h-5 w-auto',
    md: 'h-6 w-auto',
    lg: 'h-8 w-auto',
  };

  const logoSrc =
    variant === 'lime'
      ? '/vela-logo-lime-opt.png'
      : variant === 'light'
      ? '/vela-logo-white-opt.png'
      : '/vela-logo-black-opt.png';

  return (
    <div className={`inline-flex items-center ${className}`}>
      <img
        src={logoSrc}
        alt="Vela"
        className={`${sizeStyles[size]} object-contain`}
      />
    </div>
  );
};
